/*
 * Copyright 2018 Comcast Cable Communications Management, LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package vinyldns.mysql.repository
import java.util.UUID
import cats.scalatest.EitherMatchers
import java.time.Instant
import org.scalatest._
import org.scalatest.matchers.should.Matchers
import org.scalatest.wordspec.AnyWordSpec
import scalikejdbc._
import cats.effect.IO
import vinyldns.core.TestMembershipData.{okGroup, okUser}
import vinyldns.core.domain.record._
import vinyldns.core.domain.record.RecordType._
import vinyldns.core.domain.auth.AuthPrincipal
import vinyldns.core.domain.zone.{ACLRule, AccessLevel, Zone, ZoneACL}
import vinyldns.mysql.TestMySqlInstance
import vinyldns.mysql.repository.MySqlRecordSetRepository.PagingKey
import vinyldns.mysql.TransactionProvider
import java.time.temporal.ChronoUnit

class MySqlRecordSetCacheRepositoryIntegrationSpec
  extends AnyWordSpec
    with BeforeAndAfterEach
    with BeforeAndAfterAll
    with Matchers
    with EitherMatchers
    with TransactionProvider {

  import vinyldns.core.TestRecordSetData._
  import vinyldns.core.TestZoneData._
  private val recordSetCacheRepo = TestMySqlInstance.recordSetCacheRepository.asInstanceOf[MySqlRecordSetCacheRepository]

  private val recordSetRepo = TestMySqlInstance.recordSetRepository.asInstanceOf[MySqlRecordSetRepository]

  private val zoneRepo = TestMySqlInstance.zoneRepository

  override protected def beforeEach(): Unit = clear()

  override protected def afterAll(): Unit = clear()

  def clear(): Unit =
    DB.localTx { s =>
      s.executeUpdate("DELETE FROM recordset_data")
      s.executeUpdate("DELETE FROM recordset")
      s.executeUpdate("DELETE FROM zone")
    }

  def generateInserts(zone: Zone, count: Int, word: String = "insert"): List[RecordSetChange] = {
    val newRecordSetsData =
      for {
        i <- 1 to count
      } yield aaaa.copy(
        zoneId = zone.id,
        name = s"$i-${word}-apply-test",
        id = UUID.randomUUID().toString
      )

    newRecordSetsData.map(makeTestAddChange(_, zone)).toList
  }

  def insert(zone: Zone, count: Int, word: String = "insert"): List[RecordSetChange] = {
    val pendingChanges = generateInserts(zone, count, word)
    val bigPendingChangeSet = ChangeSet(pendingChanges)
    executeWithinTransaction { db: DB =>
      recordSetCacheRepo.save(db, bigPendingChangeSet).flatMap(_ => recordSetRepo.apply(db, bigPendingChangeSet))
    }.unsafeRunSync()
    pendingChanges
  }

  def insert(changes: List[RecordSetChange]): Unit = {
    val bigPendingChangeSet = ChangeSet(changes)
    executeWithinTransaction { db: DB =>
      recordSetCacheRepo.save(db, bigPendingChangeSet).flatMap(_ => recordSetRepo.apply(db, bigPendingChangeSet))
    }.unsafeRunSync()
    ()
  }

  def recordSetDataWithFQDN(recordSet: RecordSet, zone: Zone): RecordSet =
    recordSet.copy(fqdn = Some(s"""${recordSet.name}.${zone.name}"""))

  def saveZones(zones: Seq[Zone]): Unit =
    zones.foreach(zone => zoneRepo.save(zone).unsafeRunSync())

  "apply" should {
    "properly revert changes that fail processing" in {
      val existing = insert(okZone, 2).map(_.recordSet)

      val addChange = makeTestAddChange(rsOk.copy(id = UUID.randomUUID().toString))
        .copy(status = RecordSetChangeStatus.Failed)
      val updateChange =
        makePendingTestUpdateChange(existing.head, existing.head.copy(name = "updated-name"))
          .copy(status = RecordSetChangeStatus.Failed)
      val deleteChange = makePendingTestDeleteChange(existing(1))
        .copy(status = RecordSetChangeStatus.Failed)
      val revertChangeSet = ChangeSet(Seq(addChange, updateChange, deleteChange))
      executeWithinTransaction { db: DB =>
        recordSetCacheRepo.save(db, revertChangeSet).flatMap(_ => recordSetRepo.apply(db, revertChangeSet))
      }.unsafeRunSync()
      recordSetCacheRepo.getRecordSetData(rsOk.id).unsafeRunSync() shouldBe None
      recordSetCacheRepo.getRecordSetData(existing.head.id).unsafeRunSync() shouldBe Some(
        recordSetDataWithFQDN(existing.head, okZone)
      )
      recordSetCacheRepo.getRecordSetData(existing(1).id).unsafeRunSync() shouldBe Some(
        recordSetDataWithFQDN(existing(1), okZone)
      )
    }

    "apply successful and pending creates, and delete failed creates" in {
      val zone = okZone
      val recordForSuccess = RecordSet(
        "test-create-converter",
        "createSuccess",
        RecordType.A,
        123,
        RecordSetStatus.Active,
        Instant.now.truncatedTo(ChronoUnit.MILLIS),
        records = List(AData("127.0.0.1"))
      )
      val recordForPending = RecordSet(
        "test-create-converter",
        "createPending",
        RecordType.A,
        123,
        RecordSetStatus.Pending,
        Instant.now.truncatedTo(ChronoUnit.MILLIS),
        records = List(AData("127.0.0.1"))
      )
      val recordForFailed = RecordSet(
        "test-create-converter",
        "failed",
        RecordType.A,
        123,
        RecordSetStatus.Inactive,
        Instant.now.truncatedTo(ChronoUnit.MILLIS),
        records = List(AData("127.0.0.1"))
      )

      val successfulChange =
        RecordSetChange(
          zone,
          recordForSuccess,
          "abc",
          RecordSetChangeType.Create,
          RecordSetChangeStatus.Complete
        )

      val pendingChange =
        successfulChange.copy(recordSet = recordForPending, status = RecordSetChangeStatus.Pending)
      val failedChange =
        successfulChange.copy(recordSet = recordForFailed, status = RecordSetChangeStatus.Failed)

      // to be deleted - assume this was already saved as pending
      val existingPending = failedChange.copy(
        recordSet = recordForFailed.copy(status = RecordSetStatus.Pending),
        status = RecordSetChangeStatus.Pending
      )
      val existingPendingChangeSet = ChangeSet(existingPending)
      executeWithinTransaction { db: DB =>
        recordSetCacheRepo.save(db, existingPendingChangeSet).flatMap(_ => recordSetRepo.apply(db, existingPendingChangeSet))
      }.attempt.unsafeRunSync()
      recordSetCacheRepo.getRecordSetData(failedChange.recordSet.id).unsafeRunSync() shouldBe
        Some(
          existingPending.recordSet
            .copy(fqdn = Some(s"""${failedChange.recordSet.name}.${okZone.name}"""))
        )
      val createsChangeSet = ChangeSet(Seq(successfulChange, pendingChange, failedChange))
      executeWithinTransaction { db: DB =>
        recordSetCacheRepo.save(db, createsChangeSet).flatMap(_ => recordSetRepo.apply(db, createsChangeSet))
      }.attempt.unsafeRunSync()

      // success and pending changes have records saved
      recordSetCacheRepo
        .getRecordSetData(successfulChange.recordSet.id)
        .unsafeRunSync() shouldBe
        Some(recordSetDataWithFQDN(successfulChange.recordSet, okZone))
      recordSetCacheRepo
        .getRecordSetData(pendingChange.recordSet.id)
        .unsafeRunSync() shouldBe
        Some(recordSetDataWithFQDN(pendingChange.recordSet, okZone))

      // check that the pending record was deleted because of failed record change
      recordSetCacheRepo
        .getRecordSetData(failedChange.recordSet.id)
        .unsafeRunSync() shouldBe None
    }
  }
  "inserting record sets" should {
    "be idempotent for inserts" in {
      val pendingChanges = generateInserts(okZone, 1000)
      val bigPendingChangeSet = ChangeSet(pendingChanges)
      val saveRecSets = executeWithinTransaction { db: DB =>
        for {
          _ <- recordSetCacheRepo.save(db, bigPendingChangeSet)
          _ <- recordSetCacheRepo.save(db, bigPendingChangeSet)
          _ <- recordSetRepo.apply(db, bigPendingChangeSet)
          r <- recordSetRepo.apply(db, bigPendingChangeSet)
        } yield r
      }
      saveRecSets.attempt.unsafeRunSync() shouldBe right
    }
    "work for multiple inserts" in {
      val pendingChanges = generateInserts(okZone, 20)

      val bigPendingChangeSet = ChangeSet(pendingChanges)
      executeWithinTransaction { db: DB =>
        recordSetCacheRepo.save(db, bigPendingChangeSet).flatMap(_ => recordSetRepo.apply(db, bigPendingChangeSet))
      }.attempt.unsafeRunSync()
      // let's make sure we have all 1000 records
      val recordCount = recordSetCacheRepo.getRecordSetDataCount(okZone.id).unsafeRunSync()
      recordCount shouldBe 20
    }
    "batch inserts across multiple groups" in {
      // exceed the 1000-row batch group size to exercise grouped batching
      val pendingChanges = generateInserts(okZone, 2500)
      val bigPendingChangeSet = ChangeSet(pendingChanges)
      executeWithinTransaction { db: DB =>
        recordSetCacheRepo.save(db, bigPendingChangeSet).flatMap(_ => recordSetRepo.apply(db, bigPendingChangeSet))
      }.attempt.unsafeRunSync() shouldBe right
      recordSetCacheRepo.getRecordSetDataCount(okZone.id).unsafeRunSync() shouldBe 2500
    }
    "batch insert record types that have no IP (null ip column)" in {
      // CNAME/NS/TXT parse to a null ip; exercise null binding through batchByName
      val changes = List(
        cname.copy(zoneId = okZone.id, name = "cname-null-ip"),
        ns.copy(zoneId = okZone.id, name = "ns-null-ip"),
        txt.copy(zoneId = okZone.id, name = "txt-null-ip")
      ).map(makeTestAddChange(_, okZone))
      insert(changes)
      // cname(1) + ns(2 NSData) + txt(1) = 4 recordset_data rows, all with a null ip
      recordSetCacheRepo.getRecordSetDataCount(okZone.id).unsafeRunSync() shouldBe 4
      val names = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), None, None, None, None, None, NameSort.ASC)
        .unsafeRunSync()
        .recordSets
        .map(_.name)
      names should contain allElementsOf changes.map(_.recordSet.name)
    }
    "work for deletes, updates, and inserts" in {
      // create some record sets to be updated
      val existing = insert(okZone, 10).map(_.recordSet)

      // update a few, delete a few
      val deletes = existing
        .take(2)
        .map(makePendingTestDeleteChange(_, okZone).copy(status = RecordSetChangeStatus.Complete))

      // updates we will just add the letter u to
      val updates = existing.slice(3, 5).map { rs =>
        val update = rs.copy(name = "u" + rs.name)
        makeCompleteTestUpdateChange(rs, update, okZone)
      }

      // insert a few more
      val inserts = generateInserts(okZone, 2, "more-inserts")

      // exercise the entire change set
      val cs = ChangeSet(deletes ++ updates ++ inserts)
      executeWithinTransaction { db: DB =>
        recordSetCacheRepo.save(db, cs).flatMap(_ => recordSetRepo.apply(db, cs))
      }.attempt.unsafeRunSync()
      // make sure the deletes are gone
      recordSetCacheRepo.getRecordSetData(deletes(0).recordSet.id).unsafeRunSync() shouldBe None
      recordSetCacheRepo.getRecordSetData(deletes(1).recordSet.id).unsafeRunSync() shouldBe None

      // make sure the updates are updated
      recordSetCacheRepo.getRecordSetData(updates(0).recordSet.id).unsafeRunSync().map(_.name) shouldBe
        Some(updates(0).recordSet.name)
      recordSetCacheRepo.getRecordSetData(updates(1).recordSet.id).unsafeRunSync().map(_.name) shouldBe
        Some(updates(1).recordSet.name)

      // make sure the new ones are there
      recordSetCacheRepo.getRecordSetData(inserts(0).recordSet.id).unsafeRunSync().map(_.name) shouldBe
        Some(inserts(0).recordSet.name)
      recordSetCacheRepo.getRecordSetData(inserts(1).recordSet.id).unsafeRunSync().map(_.name) shouldBe
        Some(inserts(1).recordSet.name)
    }
    "apply a mixed create/update/delete changeset atomically with correct row counts" in {
      // seed 6 single-data records (1 recordset_data row each)
      val existing = insert(okZone, 6).map(_.recordSet).sortBy(_.name)

      // delete the first two
      val deletes = existing
        .take(2)
        .map(makePendingTestDeleteChange(_, okZone).copy(status = RecordSetChangeStatus.Complete))

      // update the next two (rename, same id)
      val updates = existing
        .slice(2, 4)
        .map(rs => makeCompleteTestUpdateChange(rs, rs.copy(name = "renamed-" + rs.name), okZone))

      // leave existing(4) and existing(5) untouched, and create two brand new records
      val creates = generateInserts(okZone, 2, "brand-new")

      val cs = ChangeSet(deletes ++ updates ++ creates)
      executeWithinTransaction { db: DB =>
        recordSetCacheRepo.save(db, cs).flatMap(_ => recordSetRepo.apply(db, cs))
      }.attempt.unsafeRunSync() shouldBe right

      // deletes are gone
      deletes.foreach { d =>
        recordSetCacheRepo.getRecordSetData(d.recordSet.id).unsafeRunSync() shouldBe None
      }
      // updates reflect the new name (delete-then-insert leaves exactly one row each)
      updates.foreach { u =>
        recordSetCacheRepo.getRecordSetData(u.recordSet.id).unsafeRunSync().map(_.name) shouldBe
          Some(u.recordSet.name)
      }
      // untouched seed records survive unchanged
      existing.slice(4, 6).foreach { rs =>
        recordSetCacheRepo.getRecordSetData(rs.id).unsafeRunSync().map(_.name) shouldBe Some(rs.name)
      }
      // creates are present
      creates.map(_.recordSet).foreach { rs =>
        recordSetCacheRepo.getRecordSetData(rs.id).unsafeRunSync().map(_.name) shouldBe Some(rs.name)
      }
      // 6 seeded - 2 deleted + 2 created = 6; count == 6 proves updates neither dropped
      // rows nor left duplicates (would be 4 or 8 respectively)
      recordSetCacheRepo.getRecordSetDataCount(okZone.id).unsafeRunSync() shouldBe 6
    }
    "roll back cache writes when the caller's transaction fails" in {
      val existing = insert(okZone, 6).map(_.recordSet).sortBy(_.name)
      val before = existing.map(rs => rs.id -> recordSetCacheRepo.getRecordSetData(rs.id).unsafeRunSync()).toMap

      val deletes = existing
        .take(2)
        .map(makePendingTestDeleteChange(_, okZone).copy(status = RecordSetChangeStatus.Complete))
      val updates = existing
        .slice(2, 4)
        .map(rs => makeCompleteTestUpdateChange(rs, rs.copy(name = "renamed-" + rs.name), okZone))
      val creates = generateInserts(okZone, 2, "rolled-back")
      val cs = ChangeSet(deletes ++ updates ++ creates)

      val boom = new RuntimeException("force rollback")
      val result = executeWithinTransaction { db: DB =>
        for {
          _ <- recordSetCacheRepo.save(db, cs)
          _ <- recordSetRepo.apply(db, cs)
          // the writes must be visible inside the transaction, otherwise this test proves nothing
          inTx = db.withinTx { implicit s =>
            sql"SELECT COUNT(*) FROM recordset_data WHERE recordset_id IN (${creates.map(_.recordSet.id)})"
              .map(_.int(1))
              .single
              .apply()
          }
          _ = inTx shouldBe Some(2)
          _ <- IO.raiseError[Unit](boom)
        } yield ()
      }.attempt.unsafeRunSync()
      result shouldBe Left(boom)

      // deleted and updated records keep their original data
      (deletes.map(_.recordSet.id) ++ updates.map(_.recordSet.id)).foreach { id =>
        recordSetCacheRepo.getRecordSetData(id).unsafeRunSync() shouldBe before(id)
      }
      // creates never landed
      creates.foreach { c =>
        recordSetCacheRepo.getRecordSetData(c.recordSet.id).unsafeRunSync() shouldBe None
      }
      recordSetCacheRepo.getRecordSetDataCount(okZone.id).unsafeRunSync() shouldBe 6
    }
    "not write anything until the returned IO is run" in {
      val creates = generateInserts(okZone, 2, "deferred")
      val cs = ChangeSet(creates)
      def countCreates(db: DB): Option[Int] = db.withinTx { implicit s =>
        sql"SELECT COUNT(*) FROM recordset_data WHERE recordset_id IN (${creates.map(_.recordSet.id)})"
          .map(_.int(1))
          .single
          .apply()
      }

      executeWithinTransaction { db: DB =>
        val pendingSave = recordSetCacheRepo.save(db, cs)
        // building the IO must not touch the database; earlier versions inserted eagerly here
        countCreates(db) shouldBe Some(0)
        pendingSave.map(_ => countCreates(db) shouldBe Some(2))
      }.unsafeRunSync()
    }
  }
  "list record sets" should {
    "return all record sets in a zone when optional params are not set" in {
      val existing = insert(okZone, 10).map(_.recordSet)
      val found = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), None, None, None, None, None, NameSort.ASC)
        .unsafeRunSync()
      found.recordSets should contain theSameElementsAs existing.map(
        r => recordSetDataWithFQDN(r, okZone)
      )
    }
    "return record sets after the startFrom when set" in {
      // load 5, start after the 3rd, we should get back the last two
      val existing = insert(okZone, 5).map(_.recordSet).sortBy(_.name)
      val startFrom = Some(PagingKey.toNextId(existing(2), true))
      val found = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), startFrom, None, None, None, None, NameSort.ASC)
        .unsafeRunSync()

      (found.recordSets should contain).theSameElementsInOrderAs(
        existing
          .drop(3)
          .map(r => recordSetDataWithFQDN(r, okZone))
      )
    }
    "return the record sets after the startFrom respecting maxItems" in {
      // load 5, start after the 2nd, take 2, we should get back the 3rd and 4th
      val existing = insert(okZone, 5).map(_.recordSet).sortBy(_.name)
      val startFrom = Some(PagingKey.toNextId(existing(1), true))
      val found = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), startFrom, Some(2), None, None, None, NameSort.ASC)
        .unsafeRunSync()

      (found.recordSets should contain).theSameElementsInOrderAs(
        existing
          .slice(2, 4)
          .map(r => recordSetDataWithFQDN(r, okZone))
      )
    }
    "return the record sets after startFrom respecting maxItems and filter" in {
      val recordNames =
        List("aaa", "bbb", "ccc", "ddd", "eeez", "fffz", "ggg", "hhhz", "iii", "jjj")
      val expectedNames = recordNames.filter(_.contains("z"))

      val newRecordSets =
        for {
          n <- recordNames
        } yield aaaa.copy(zoneId = okZone.id, name = n, id = UUID.randomUUID().toString)

      val changes = newRecordSets.map(makeTestAddChange(_, okZone))
      insert(changes)

      val startFrom = Some(PagingKey.toNextId(newRecordSets(1), true))
      val found = recordSetCacheRepo
        .listRecordSetData(
          Some(okZone.id),
          startFrom,
          Some(3),
          Some("*z*"),
          None,
          None,
          NameSort.ASC
        )
        .unsafeRunSync()
      (found.recordSets.map(_.name) should contain).theSameElementsInOrderAs(expectedNames)
    }
    "return record sets using starts with wildcard" in {
      val recordNames = List("aaa", "aab", "ccc")
      val expectedNames = recordNames.filter(_.startsWith("aa"))

      val newRecordSets =
        for {
          n <- recordNames
        } yield aaaa.copy(zoneId = okZone.id, name = n, id = UUID.randomUUID().toString)

      val changes = newRecordSets.map(makeTestAddChange(_, okZone))
      insert(changes)

      val found = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), None, Some(3), Some("aa*"), None, None, NameSort.ASC)
        .unsafeRunSync()
      (found.recordSets.map(_.name) should contain).theSameElementsInOrderAs(expectedNames)
    }
    "return record sets using ends with wildcard" in {
      val recordNames = List("aaa", "aab", "ccb")
      val expectedNames = recordNames.filter(_.endsWith("b"))

      val newRecordSets =
        for {
          n <- recordNames
        } yield aaaa.copy(zoneId = okZone.id, name = n, id = UUID.randomUUID().toString)

      val changes = newRecordSets.map(makeTestAddChange(_, okZone))
      insert(changes)

      val found = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), None, Some(3), Some("*b"), None, None, NameSort.ASC)
        .unsafeRunSync()
      (found.recordSets.map(_.name) should contain).theSameElementsInOrderAs(expectedNames)
    }
    "return record sets exact match with no wildcards" in {
      // load some deterministic names so we can filter and respect max items
      val recordNames = List("aaa", "aab", "ccb")
      val expectedNames = List("aaa")

      val newRecordSets =
        for {
          n <- recordNames
        } yield aaaa.copy(zoneId = okZone.id, name = n, id = UUID.randomUUID().toString)

      val changes = newRecordSets.map(makeTestAddChange(_, okZone))
      insert(changes)

      val found = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), None, Some(3), Some("aaa"), None, None, NameSort.ASC)
        .unsafeRunSync()
      (found.recordSets.map(_.name) should contain).theSameElementsInOrderAs(expectedNames)
    }
    "return select types of recordsets in a zone" in {
      insert(okZone, 10).map(_.recordSet)
      val found = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), None, None, None, Some(Set(CNAME)), None, NameSort.ASC)
        .unsafeRunSync()
      found.recordSets shouldBe List()
      found.recordTypeFilter shouldBe Some(Set(CNAME))
    }
    "return all recordsets in a zone in descending order" in {
      val existing = insert(okZone, 10).map(_.recordSet)
      val found = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), None, None, None, None, None, NameSort.DESC)
        .unsafeRunSync()
      found.recordSets should contain theSameElementsAs existing.map(
        r => recordSetDataWithFQDN(r, okZone)
      )
      found.nameSort shouldBe NameSort.DESC
    }
    "pages through the list properly" in {
      // load 5 records, pages of 2, last page should have 1 result and no next id
      val existing = insert(okZone, 5).map(_.recordSet).sortBy(_.name)
      val page1 = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), None, Some(2), None, None, None, NameSort.ASC)
        .unsafeRunSync()
      (page1.recordSets should contain).theSameElementsInOrderAs(
        existing
          .slice(0, 2)
          .map(r => recordSetDataWithFQDN(r, okZone))
      )
      page1.nextId shouldBe Some(PagingKey.toNextId(page1.recordSets(1), true))

      val page2 = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), page1.nextId, Some(2), None, None, None, NameSort.ASC)
        .unsafeRunSync()
      (page2.recordSets should contain).theSameElementsInOrderAs(
        existing
          .slice(2, 4)
          .map(r => recordSetDataWithFQDN(r, okZone))
      )
      page2.nextId shouldBe Some(PagingKey.toNextId(page2.recordSets(1), true))

      val page3 = recordSetCacheRepo
        .listRecordSetData(Some(okZone.id), page2.nextId, Some(2), None, None, None, NameSort.ASC)
        .unsafeRunSync()
      (page3.recordSets should contain).theSameElementsInOrderAs(
        existing
          .slice(4, 5)
          .map(r => recordSetDataWithFQDN(r, okZone))
      )
      page3.nextId shouldBe None
    }

    "return applicable recordsets in ascending order when recordNameFilter is given" in {
      val existing = insert(okZone, 10).map(_.recordSet)
      val found = recordSetCacheRepo
        .listRecordSetData(None, None, None, Some("*.ok*"), None, None, NameSort.ASC)
        .unsafeRunSync()
      found.recordSets should contain theSameElementsAs existing.map(
        r => recordSetDataWithFQDN(r, okZone)
      )
    }
    "return applicable recordsets in descending order when recordNameFilter is given and name sort is descending" in {
      val existing = insert(okZone, 10).map(_.recordSet)
      val found = recordSetCacheRepo
        .listRecordSetData(None, None, None, Some("*.recordsets."), None, None, NameSort.DESC)
        .unsafeRunSync()
      found.recordSets should contain theSameElementsAs existing
        .map(r => recordSetDataWithFQDN(r, okZone))
        .reverse
    }
    "omit recordsets from groups if the user has more than 30 groups when doing a global search" in {
      val groups = (1 to 40).map { num =>
        okGroup.copy(name = "%02d".format(num), id = UUID.randomUUID().toString)
      }

      val zones = groups.map { group =>
        okZone.copy(
          name = s"${group.name}.",
          id = UUID.randomUUID().toString,
          adminGroupId = group.id,
          acl = ZoneACL()
        )
      }

      val changes = zones.map { zone =>
        makeTestAddChange(
          aaaa.copy(
            zoneId = zone.id,
            name = s"${zone.name.dropRight(1)}-record",
            id = UUID.randomUUID().toString
          ),
          zone
        )
      }

      saveZones(zones)
      insert(changes.toList)

      val auth = AuthPrincipal(okUser, groups.map(_.id))

      val found = recordSetCacheRepo
        .listRecordSetData(None, None, None, Some("*"), None, None, NameSort.ASC, Some(auth))
        .unsafeRunSync()

      found.recordSets.map(_.zoneId) should contain theSameElementsAs zones.take(29).map(_.id)
      found.totalCount shouldBe Some(29)
    }
    "return recordsets from zones shared with everyone when doing a global search" in {
      val allAccessZone = okZone.copy(
        name = "all-access-recordsets.",
        id = UUID.randomUUID().toString,
        acl = ZoneACL(
          rules = Set(
            ACLRule(
              accessLevel = AccessLevel.Read,
              userId = None,
              groupId = None
            )
          )
        )
      )
      val noAccessZone = abcZone.copy(
        name = "no-access-recordsets.",
        id = UUID.randomUUID().toString,
        adminGroupId = okGroup.id,
        acl = ZoneACL()
      )

      val allAccessRecord = aaaa.copy(
        zoneId = allAccessZone.id,
        name = "all-access-record",
        id = UUID.randomUUID().toString
      )
      val noAccessRecord = aaaa.copy(
        zoneId = noAccessZone.id,
        name = "no-access-record",
        id = UUID.randomUUID().toString
      )

      val allAccessChange = makeTestAddChange(allAccessRecord, allAccessZone)
      val noAccessChange = makeTestAddChange(noAccessRecord, noAccessZone)

      saveZones(Seq(allAccessZone, noAccessZone))
      insert(List(allAccessChange, noAccessChange))

      val found = recordSetCacheRepo
        .listRecordSetData(
          None,
          None,
          None,
          Some("*access-record*"),
          None,
          None,
          NameSort.ASC,
          Some(AuthPrincipal(okUser, Seq.empty))
        )
        .unsafeRunSync()

      found.recordSets should contain theSameElementsAs List(recordSetDataWithFQDN(allAccessChange.recordSet, allAccessZone))
      found.totalCount shouldBe Some(1)
    }
    "return no recordsets when no zoneId or recordNameFilter are given" in {
      val found =
        recordSetCacheRepo.listRecordSetData(None, None, None, None, None, None, NameSort.ASC).unsafeRunSync()
      found.recordSets shouldBe empty
    }
  }

  "deleteRecordSetsInZone" should {
    "delete recordsets from table with matching zone id" in {
      insert(okZone, 20)
      insert(abcZone, 10)

      recordSetCacheRepo.getRecordSetDataCount(okZone.id).unsafeRunSync() shouldBe 20
      recordSetCacheRepo.getRecordSetDataCount(abcZone.id).unsafeRunSync() shouldBe 10
      executeWithinTransaction { db: DB =>
        recordSetCacheRepo.deleteRecordSetDataInZone(db, okZone.id, okZone.name)}.unsafeRunSync() should not be a[Throwable]

      recordSetCacheRepo.getRecordSetDataCount(okZone.id).unsafeRunSync() shouldBe 0
      recordSetCacheRepo.getRecordSetDataCount(abcZone.id).unsafeRunSync() shouldBe 10
    }

    "not fail if there is nothing to delete" in {
      recordSetCacheRepo.getRecordSetDataCount(okZone.id).unsafeRunSync() shouldBe 0
      executeWithinTransaction { db: DB =>
        recordSetCacheRepo.deleteRecordSetDataInZone(db,okZone.id, okZone.name)}.unsafeRunSync() should not be a[Throwable]
    }
  }
}
