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

package vinyldns.api.engine

import java.util.UUID

import cats.effect.IO
import org.mockito.Matchers._
import org.mockito.Mockito._
import org.scalatest.matchers.should.Matchers
import org.scalatest.wordspec.AnyWordSpec
import org.scalatestplus.mockito.MockitoSugar
import scalikejdbc._
import vinyldns.core.TestRecordSetData.{aaaa, makeTestAddChange}
import vinyldns.core.TestZoneData.{okZone, zoneChangePending}
import vinyldns.core.domain.record.ChangeSet
import vinyldns.core.domain.zone.ZoneRepository.DuplicateZoneError
import vinyldns.core.domain.zone._
import vinyldns.mysql.{TestMySqlInstance, TransactionProvider}
import vinyldns.mysql.repository.MySqlZoneRepository

class ZoneChangeHandlerTransactionIntegrationSpec
    extends AnyWordSpec
    with Matchers
    with MockitoSugar
    with TransactionProvider {

  "ZoneChangeHandler" should {
    "roll back zone, record and cache deletion on failure and allow a retry" in {
      val zone = okZone.copy(
        id = UUID.randomUUID().toString,
        name = s"${UUID.randomUUID().toString}.rollback-test."
      )
      val recordChange = makeTestAddChange(
        aaaa.copy(zoneId = zone.id, name = "rollback-test"),
        zone
      )
      val recordSet = recordChange.recordSet
      val changeSet = ChangeSet(Seq(recordChange))
      val zoneChangeRepository = mock[ZoneChangeRepository]
      val failure = new RuntimeException("zone delete failed")
      val failedZoneRepository = new MySqlZoneRepository {
        override def save(db: DB, zone: Zone): IO[Either[DuplicateZoneError, Zone]] =
          super.save(db, zone).flatMap(_ => IO.raiseError(failure))
      }

      val realZoneRepository = TestMySqlInstance.zoneRepository
      val realRecordSetRepository = TestMySqlInstance.recordSetRepository
      val realRecordSetCacheRepository = TestMySqlInstance.recordSetCacheRepository

      def cachedRows(): List[(String, String)] =
        DB.readOnly { implicit session =>
          sql"""
            SELECT fqdn, record_data
              FROM recordset_data
             WHERE recordset_id = ${recordSet.id}
          """.map(row => (row.string("fqdn"), row.string("record_data"))).list.apply()
        }

      def cleanup(): Unit =
        executeWithinTransaction { db: DB =>
          for {
            _ <- realRecordSetRepository.deleteRecordSetsInZone(db, zone.id, zone.name)
            _ <- realRecordSetCacheRepository.deleteRecordSetDataInZone(db, zone.id, zone.name)
            saved <- realZoneRepository.save(db, zone.copy(status = ZoneStatus.Deleted))
            _ <- saved match {
              case Left(error) => IO.raiseError(new IllegalStateException(error.message))
              case Right(_) => IO.unit
            }
            _ <- IO {
              db.withinTx { implicit session =>
                sql"DELETE FROM zone_access WHERE zone_id = ${zone.id}".update().apply()
              }
            }
          } yield ()
        }.unsafeRunSync()

      try {
        realZoneRepository.save(zone).unsafeRunSync() shouldBe Right(zone)
        executeWithinTransaction { db: DB =>
          for {
            _ <- realRecordSetCacheRepository.save(db, changeSet)
            _ <- realRecordSetRepository.apply(db, changeSet)
          } yield ()
        }.unsafeRunSync()

        val expectedRecordSet =
          Some(recordSet.copy(fqdn = Some(s"${recordSet.name}.${zone.name}")))
        realRecordSetRepository
          .getRecordSet(recordSet.id)
          .unsafeRunSync() shouldBe expectedRecordSet
        val originalCachedRows = cachedRows()
        originalCachedRows should have size recordSet.records.size

        val deleteChange = zoneChangePending.copy(changeType = ZoneChangeType.Delete, zone = zone)
        val handler =
          ZoneChangeHandler(
            failedZoneRepository,
            zoneChangeRepository,
            realRecordSetRepository,
            realRecordSetCacheRepository,
            this
          )

        handler(deleteChange).attempt.unsafeRunSync() shouldBe Left(failure)
        realZoneRepository.getZone(zone.id).unsafeRunSync() shouldBe Some(zone)
        realRecordSetRepository
          .getRecordSet(recordSet.id)
          .unsafeRunSync() shouldBe expectedRecordSet
        cachedRows() shouldBe originalCachedRows
        verify(zoneChangeRepository, never()).save(any[ZoneChange])

        val completedChange = deleteChange.copy(
          zone = zone.copy(status = ZoneStatus.Deleted),
          status = ZoneChangeStatus.Synced
        )
        doReturn(IO.pure(completedChange)).when(zoneChangeRepository).save(completedChange)
        val retryHandler = ZoneChangeHandler(
          realZoneRepository,
          zoneChangeRepository,
          realRecordSetRepository,
          realRecordSetCacheRepository,
          this
        )

        retryHandler(deleteChange).unsafeRunSync() shouldBe completedChange
        realZoneRepository.getZone(zone.id).unsafeRunSync() shouldBe None
        realRecordSetRepository.getRecordSet(recordSet.id).unsafeRunSync() shouldBe None
        cachedRows() shouldBe empty
        verify(zoneChangeRepository).save(completedChange)
      } finally cleanup()
    }
  }
}
