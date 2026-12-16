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

package vinyldns.api.domain.zone

import cats.syntax.either._
import com.comcast.ip4s.Cidr
import java.time.Instant
import java.time.temporal.ChronoUnit
import vinyldns.api.Interfaces.ensuring
import vinyldns.core.domain.Encryption
import vinyldns.core.domain.membership.User
import vinyldns.core.domain.record.RecordType
import vinyldns.core.domain.zone.{ACLRule, Zone, ZoneACL, ZoneConnection}
import vinyldns.core.domain.zone.generate.DnsProviderConfig

import scala.util.{Failure, Success, Try}

class ZoneValidations(syncDelayMillis: Int) {

  private val customConnectionError = InvalidRequest(
    "Custom zone connections are not supported; use a configured backendId"
  )

  def outsideSyncDelay(zone: Zone): Either[Throwable, Unit] =
    zone.latestSync match {
      case Some(time) if Instant.now.truncatedTo(ChronoUnit.MILLIS).toEpochMilli - time.toEpochMilli < syncDelayMillis => {
        RecentSyncError(s"Zone ${zone.name} was recently synced. Cannot complete sync").asLeft
      }
      case _ => Right(())
    }

  def noCustomZoneConnections(
      connection: Option[ZoneConnection],
      transferConnection: Option[ZoneConnection]
  ): Either[Throwable, Unit] =
    ensuring(customConnectionError)(connection.isEmpty && transferConnection.isEmpty)

  // Allows removing a pre-existing connection, but rejects introducing or modifying one.
  def noCustomZoneConnectionUpdates(newZone: Zone, existingZone: Zone): Either[Throwable, Unit] =
    if (
      newZone.connection != existingZone.connection ||
      newZone.transferConnection != existingZone.transferConnection
    ) {
      noCustomZoneConnections(newZone.connection, newZone.transferConnection)
    } else {
      Right(())
    }

  // TODO - zone ACL validations should happen up front as input validation longer term
  def isValidZoneAcl(acl: ZoneACL): Either[Throwable, Unit] =
    acl.rules.foldLeft(().asRight[Throwable]) {
      case (acc, rule) => acc.flatMap(_ => isValidAclRule(rule))
    }

  def isValidAclRule(rule: ACLRule): Either[Throwable, Unit] =
    for {
      _ <- isUserOrGroupRule(rule)
      _ <- aclRuleMaskIsValid(rule)
    } yield ()

  def isUserOrGroupRule(rule: ACLRule): Either[Throwable, Unit] =
    ensuring(InvalidRequest("Invalid ACL rule: ACL rules must have a group or user id")) {
      (rule.groupId ++ rule.userId).size == 1
    }

  def isValidGenerateZoneConn(responseCode : Int, responseMsg : String): Either[Throwable, Unit] =
    ensuring(InvalidRequest(responseMsg)) {
      responseCode >= 200 && responseCode < 300
    }

  def aclRuleMaskIsValid(rule: ACLRule): Either[Throwable, Unit] =
    rule.recordMask match {
      case Some(mask) if rule.recordTypes == Set(RecordType.PTR) =>
        Try(Cidr.fromString(mask).get) match {
          case Success(_) => Right(())
          case Failure(_) =>
            InvalidRequest(s"PTR types must have no mask or a valid CIDR mask: Invalid CIDR block").asLeft
        }
      case Some(_) if rule.recordTypes.contains(RecordType.PTR) =>
        InvalidRequest("Multiple record types including PTR must have no mask").asLeft
      case Some(mask) =>
        Try("string".matches(mask)) match {
          case Success(_) => ().asRight
          case Failure(_) => InvalidRequest(s"record mask $mask is an invalid regex").asLeft
        }
      case None => ().asRight
    }

  // Validates that the zone is either not shared or shared and the user is a super or support user
  def validateSharedZoneAuthorized(zoneShared: Boolean, user: User): Either[Throwable, Unit] =
    ensuring(NotAuthorizedError("Not authorized to create shared zones."))(
      !zoneShared || user.isSuper || user.isSupport
    )

  // Validates that the zone shared status has not been changed, or changed and the user is a super user
  def validateSharedZoneAuthorized(
      currentShared: Boolean,
      updateShared: Boolean,
      user: User
  ): Either[Throwable, Unit] =
    ensuring(
      NotAuthorizedError(
        s"Not authorized to update zone shared status from $currentShared to $updateShared."
      )
    )(currentShared == updateShared || user.isSuper || user.isSupport)

  // The redacted key means "keep the stored key"; reject it when there is none to keep.
  def connectionKeyNotRedacted(zone: Zone): Either[Throwable, Unit] =
    List("connection" -> zone.connection, "transferConnection" -> zone.transferConnection)
      .collectFirst { case (field, Some(c)) if Encryption.isRedacted(c.key) => field } match {
      case Some(field) =>
        InvalidRequest(s"Zone $field key must be provided and cannot be the redacted value.").asLeft
      case None => Right(())
    }

  def validateProvider(
                        provider: String,
                        availableProviders: Map[String, DnsProviderConfig]
                      ): Either[Throwable, DnsProviderConfig] =
    availableProviders.get(provider.toLowerCase) match {
      case Some(config) => Right(config)
      case None => Left(InvalidRequest(s"Unsupported DNS provider: $provider"))
    }

  // The provider of an existing generated zone cannot be switched on update: the saved record
  // still points at the original provider, so allowing a different provider here would leave the
  // record inconsistent with the endpoint the update was actually sent to.
  def validateProviderUnchanged(
                                 requestedProvider: String,
                                 existingProvider: String
                               ): Either[Throwable, Unit] =
    ensuring(
      InvalidRequest(
        s"Cannot change the DNS provider of an existing generated zone " +
          s"(current: '$existingProvider', requested: '$requestedProvider')."
      )
    )(requestedProvider.equalsIgnoreCase(existingProvider))

  def validateZoneName(zoneName: String): Either[Throwable, Unit] =
    ensuring(InvalidRequest(s"Invalid zone name: $zoneName")) {
      zoneName.matches("""^[a-zA-Z0-9.-]+\.$""")
    }
}
