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

package vinyldns.core.domain.zone

import java.time.Instant
import java.time.temporal.ChronoUnit
import vinyldns.core.TestZoneData._
import vinyldns.core.domain.{Encrypted, Encryption}
import vinyldns.core.domain.zone.generate.GenerateZone
import org.scalatest.matchers.should.Matchers
import org.scalatest.wordspec.AnyWordSpec
import vinyldns.core.TestMembershipData.okGroup

class ZoneSpec extends AnyWordSpec with Matchers {

  "Zone" should {
    "toString should output a zone properly" in {
      val result = zoneActive.toString

      result should include("id=\"" + zoneActive.id + "\"")
      result should include("name=\"" + zoneActive.name + "\"")
      result should include("connection=\"" + zoneActive.connection + "\"")
      result should include("transferConnection=\"" + zoneActive.transferConnection + "\"")
      result should include("account=\"" + zoneActive.account + "\"")
      result should include("status=\"" + zoneActive.status + "\"")
      result should include("shared=\"" + zoneActive.shared + "\"")
      result should include("reverse=\"" + zoneActive.isReverse + "\"")
      result should include("isTest=\"" + zoneActive.isReverse + "\"")

      result shouldNot include("updated=")
      result shouldNot include("latestSync=")
    }
    "toString should output a zone properly with updated and latestSync" in {
      val time = Instant.now.truncatedTo(ChronoUnit.MILLIS)
      val result = zoneActive.copy(updated = Some(time), latestSync = Some(time)).toString

      result should include("id=\"" + zoneActive.id + "\"")
      result should include("name=\"" + zoneActive.name + "\"")
      result should include("connection=\"" + zoneActive.connection + "\"")
      result should include("transferConnection=\"" + zoneActive.transferConnection + "\"")
      result should include("account=\"" + zoneActive.account + "\"")
      result should include("status=\"" + zoneActive.status + "\"")
      result should include("shared=\"" + zoneActive.shared + "\"")
      result should include("reverse=\"" + zoneActive.isReverse + "\"")
      result should include("isTest=\"" + zoneActive.isReverse + "\"")
      result should include("updated=\"" + time + "\"")
      result should include("latestSync=\"" + time + "\"")
    }
    "add an ACL rule" in {
      val result = zoneActive.addACLRule(userAclRule)

      result.acl.rules should contain(userAclRule)
    }
    "remove an ACL rule" in {
      val zone1 = zoneActive.addACLRule(userAclRule)
      val zone2 = zone1.addACLRule(groupAclRule)
      val result = zone2.deleteACLRule(groupAclRule)

      (result.acl.rules should contain).only(userAclRule)
    }
    "preserve the stored connection key when update sends the redacted sentinel" in {
      val existing = zoneActive
      val redacted = existing.connection.get.copy(key = Encrypted(Encryption.RedactedKey))
      val input = UpdateZoneInput(
        id = existing.id,
        name = existing.name,
        email = existing.email,
        connection = Some(redacted),
        transferConnection = None,
        adminGroupId = existing.adminGroupId
      )

      val result = Zone(input, existing)

      result.connection.get.key shouldBe existing.connection.get.key
    }
    "preserve the stored transfer connection key when update sends the redacted sentinel" in {
      val existing = zoneActive.copy(transferConnection = zoneActive.connection)
      val redacted = existing.transferConnection.get.copy(key = Encrypted(Encryption.RedactedKey))
      val input = UpdateZoneInput(
        id = existing.id,
        name = existing.name,
        email = existing.email,
        connection = None,
        transferConnection = Some(redacted),
        adminGroupId = existing.adminGroupId
      )

      val result = Zone(input, existing)

      result.transferConnection.get.key shouldBe existing.transferConnection.get.key
    }
    "leave the redacted sentinel in place when there is no stored connection to keep" in {
      val existing = zoneActive.copy(connection = None, transferConnection = None)
      val redacted = zoneActive.connection.get.copy(key = Encrypted(Encryption.RedactedKey))
      val input = UpdateZoneInput(
        id = existing.id,
        name = existing.name,
        email = existing.email,
        connection = Some(redacted),
        transferConnection = Some(redacted),
        adminGroupId = existing.adminGroupId
      )

      val result = Zone(input, existing)

      // ZoneService rejects this afterwards via connectionKeyNotRedacted
      result.connection.get.key.value shouldBe Encryption.RedactedKey
      result.transferConnection.get.key.value shouldBe Encryption.RedactedKey
    }
    "apply a new connection key when update sends a real key" in {
      val existing = zoneActive
      val rotated = existing.connection.get.copy(key = Encrypted("rotated-key"))
      val input = UpdateZoneInput(
        id = existing.id,
        name = existing.name,
        email = existing.email,
        connection = Some(rotated),
        transferConnection = None,
        adminGroupId = existing.adminGroupId
      )

      val result = Zone(input, existing)

      result.connection.get.key shouldBe Encrypted("rotated-key")
    }
  }

  "Generate Zone" should {
    "toString should output a generate zone properly" in {
      val result = generateBindZone.toString

      result should include("id=\"" + generateBindZone.id + "\"")
      result should include("groupId=\"" + generateBindZone.groupId + "\"")
      result should include("provider=\"" + generateBindZone.provider + "\"")
      result should include("zoneName=\"" + generateBindZone.zoneName + "\"")
      result should include("status=\"" + generateBindZone.status + "\"")
      result should include("created=\"" + generateBindZone.created + "\"")
    }

    "build a GenerateZone instance from ZoneGenerationInput with server-owned fields defaulted" in {
      val result = GenerateZone(inputBindZone)

      result.groupId shouldEqual okGroup.id
      result.provider shouldEqual "bind"
      result.zoneName shouldEqual okZone.name
      result.providerParams shouldEqual bindProviderParams
      // Server-owned fields are not taken from the input
      result.response shouldEqual None
      result.status shouldEqual ZoneStatus.Active
    }
  }
}
