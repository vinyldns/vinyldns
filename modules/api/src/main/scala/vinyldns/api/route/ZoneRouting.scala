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

package vinyldns.api.route

import akka.http.scaladsl.model.StatusCodes
import akka.http.scaladsl.server._
import akka.util.Timeout
import org.slf4j.{Logger, LoggerFactory}
import vinyldns.api.Interfaces._
import vinyldns.api.config.LimitsConfig
import vinyldns.api.domain.membership.EmailValidationError
import vinyldns.api.domain.zone._
import vinyldns.core.crypto.CryptoAlgebra
import vinyldns.core.domain.zone._
import vinyldns.core.domain.zone.generate._

import java.security.GeneralSecurityException
import scala.concurrent.duration._

case class GetZoneResponse(zone: ZoneInfo)
case class GetZoneDetailsResponse(zone: ZoneDetails)
case class ZoneRejected(zone: Zone, errors: List[String])

object ZoneRoute {
  val InvalidConnectionKeyMessage = "Invalid zone connection key"
}

class ZoneRoute(
    zoneService: ZoneServiceAlgebra,
    generateZoneService: GenerateZoneServiceAlgebra,
    limitsConfig: LimitsConfig,
    val vinylDNSAuthenticator: VinylDNSAuthenticator,
    crypto: CryptoAlgebra
) extends VinylDNSJsonProtocol
    with VinylDNSDirectives[Throwable] {

  def getRoutes: Route = zoneRoute

  def logger: Logger = LoggerFactory.getLogger(classOf[ZoneRoute])

  final private val DEFAULT_MAX_ITEMS: Int = limitsConfig.ZONE_ROUTING_DEFAULT_MAX_ITEMS
  final private val MAX_ITEMS_LIMIT: Int = limitsConfig.ZONE_ROUTING_MAX_ITEMS_LIMIT

  // Timeout must be long enough to allow the cluster to form
  implicit val zoneCmdTimeout: Timeout = Timeout(10.seconds)

  def handleErrors(errors: Throwable): PartialFunction[Throwable, Route] = {
    case ZoneAlreadyExistsError(msg) => complete(StatusCodes.Conflict, msg)
    // Safety net for the generated-zone unique name index: a conflict reaching the route from
    // any path (not just create) is a 409, never an unhandled 500.
    case DuplicateGenerateZoneNameError(zoneName) =>
      complete(StatusCodes.Conflict, s"Zone with name $zoneName already exists.")
    case ConnectionFailed(_, msg) => complete(StatusCodes.BadRequest, msg)
    case ZoneValidationFailed(zone, errorList, _) =>
      complete(StatusCodes.BadRequest, ZoneRejected(zone, errorList))
    case NotAuthorizedError(msg) => complete(StatusCodes.Forbidden, msg)
    case InvalidGroupError(msg) => complete(StatusCodes.BadRequest, msg)
    case ZoneNotFoundError(msg) => complete(StatusCodes.NotFound, msg)
    case ZoneUnavailableError(msg) => complete(StatusCodes.Conflict, msg)
    case InvalidSyncStateError(msg) => complete(StatusCodes.BadRequest, msg)
    case PendingUpdateError(msg) => complete(StatusCodes.Conflict, msg)
    case RecentSyncError(msg) => complete(StatusCodes.Forbidden, msg)
    case ZoneInactiveError(msg) => complete(StatusCodes.BadRequest, msg)
    case InvalidRequest(msg) => complete(StatusCodes.BadRequest, msg)
    case EmailValidationError(msg) => complete(StatusCodes.BadRequest, msg)
  }

  val zoneRoute: Route = path("zones") {
    (post & monitor("Endpoint.connectZone")) {
      authenticateAndExecuteWithEntity[ZoneCommandResult, ConnectZoneInput](
        (authPrincipal, connectZoneInput) =>
          encrypt(connectZoneInput).toResult.flatMap(zoneService.connectToZone(_, authPrincipal))
      ) { chg =>
        complete(StatusCodes.Accepted, chg)
      }
    } ~
      (get & monitor("Endpoint.listZones")) {
        parameters(
          "nameFilter".?,
          "startFrom".as[String].?,
          "maxItems".as[Int].?(DEFAULT_MAX_ITEMS),
          "searchByAdminGroup".as[Boolean].?(false),
          "ignoreAccess".as[Boolean].?(false),
          "includeReverse".as[Boolean].?(true)
        ) {
          (
              nameFilter: Option[String],
              startFrom: Option[String],
              maxItems: Int,
              searchByAdminGroup: Boolean,
              ignoreAccess: Boolean,
              includeReverse: Boolean
          ) =>
            {
              handleRejections(invalidQueryHandler) {
                validate(
                  0 < maxItems && maxItems <= MAX_ITEMS_LIMIT,
                  s"maxItems was $maxItems, maxItems must be between 0 and $MAX_ITEMS_LIMIT"
                ) {
                  authenticateAndExecute(
                    zoneService
                      .listZones(_, nameFilter, startFrom, maxItems, searchByAdminGroup, ignoreAccess, includeReverse)
                  ) { result =>
                    complete(StatusCodes.OK, result)
                  }
                }
              }
            }
        }
      }
  } ~ path("zones" / "deleted" / "changes") {
      (get & monitor("Endpoint.listDeletedZones")) {
        parameters(
          "nameFilter".?,
          "startFrom".as[String].?,
          "maxItems".as[Int].?(DEFAULT_MAX_ITEMS),
          "ignoreAccess".as[Boolean].?(false)
        ) {
          (
            nameFilter: Option[String],
            startFrom: Option[String],
            maxItems: Int,
            ignoreAccess: Boolean
          ) =>
          {
            handleRejections(invalidQueryHandler) {
              validate(
                0 < maxItems && maxItems <= MAX_ITEMS_LIMIT,
                s"maxItems was $maxItems, maxItems must be between 0 and $MAX_ITEMS_LIMIT"
              ) {
                authenticateAndExecute(
                  zoneService
                    .listDeletedZones(_, nameFilter, startFrom, maxItems, ignoreAccess)
                ) { result =>
                  complete(StatusCodes.OK, result)
                }
              }
            }
          }
        }
      }
    } ~
    path("zones" / "generate") {
      (post & monitor("Endpoint.generateZone")) {
        authenticateAndExecuteWithEntity[GenerateZone, ZoneGenerationInput](
          (authPrincipal, zoneGenerationInput) =>
            generateZoneService.handleGenerateZoneRequest(zoneGenerationInput, authPrincipal)
        ) { response =>
          complete(StatusCodes.Accepted -> response)
        }
      } ~
      (put & monitor("Endpoint.updateGeneratedZone")) {
        authenticateAndExecuteWithEntity[GenerateZone, ZoneGenerationInput](
          (authPrincipal, generateZone) =>
            generateZoneService.handleUpdateGeneratedZoneRequest(generateZone, authPrincipal)
        ) { response =>
          complete(StatusCodes.Accepted, response)
        }
      }
    } ~
    path("zones" / "generate" / "info") {
      (get & monitor("Endpoint.listGeneratedZones")) {
        parameters(
          "nameFilter".?,
          "startFrom".as[String].?,
          "maxItems".as[Int].?(DEFAULT_MAX_ITEMS),
          "searchByAdminGroup".as[Boolean].?(false)
        ) {
          (
            nameFilter: Option[String],
            startFrom: Option[String],
            maxItems: Int,
            searchByAdminGroup: Boolean
          ) => {
            handleRejections(invalidQueryHandler) {
              validate(
                0 < maxItems && maxItems <= MAX_ITEMS_LIMIT,
                s"maxItems was $maxItems, maxItems must be between 0 and $MAX_ITEMS_LIMIT"
              ) {
                authenticateAndExecute(
                  generateZoneService
                    .listGeneratedZones(_, nameFilter, startFrom, maxItems, searchByAdminGroup)
                ) { result =>
                  complete(StatusCodes.OK, result)
                }
              }
            }
          }
        }
      }
    } ~
    path("zones" / "generate" / "name" / Segment) { zoneName =>
      (get & monitor("Endpoint.getGenerateZoneByName")) {
        authenticateAndExecute(generateZoneService.getGenerateZoneByName(zoneName, _)) { zone =>
          complete(StatusCodes.OK, zone)
        }
      }
    } ~
    path("zones" / "generate" / "id" / Segment) { id =>
      (get & monitor("Endpoint.getGenerateZone")) {
        authenticateAndExecute(generateZoneService.getGeneratedZoneById(id, _)) { zone =>
          complete(StatusCodes.OK, zone)
        }
      }
    } ~
    path("zones" / "generate" / "allowedDNSProviders") {
      (get & monitor("Endpoint.getBackendIds")) {
        authenticateAndExecute(_ => generateZoneService.allowedDNSProviders()) { allowedProviders =>
          complete(StatusCodes.OK, allowedProviders)
        }
      }
    } ~
    path("zones" / "generate" / "nameservers") {
      (get & monitor("Endpoint.getBackendIds")) {
        authenticateAndExecute(_ => generateZoneService.dnsNameServers()) { NS =>
          complete(StatusCodes.OK, NS)
        }
      }
    } ~
    path("zones" / "generate" / Segment) { id =>
      (delete & monitor("Endpoint.deleteGeneratedZone")) {
        authenticateAndExecute(generateZoneService.handleDeleteGeneratedZoneRequest(id, _)) { response =>
          complete(StatusCodes.Accepted, response)
        }
      }
    } ~
    path("zones" / "backendids") {
      (get & monitor("Endpoint.getBackendIds")) {
        authenticateAndExecute(_ => zoneService.getBackendIds()) { ids =>
          complete(StatusCodes.OK, ids)
        }
      }
    } ~
    path("zones" / "name" / Segment) { zoneName =>
      authenticateAndExecute(zoneService.getZoneByName(zoneName, _)) { zone =>
        complete(StatusCodes.OK, GetZoneResponse(zone))
      }
    } ~
    path("zones" / Segment) { id =>
      (get & monitor("Endpoint.getZone")) {
        authenticateAndExecute(zoneService.getZone(id, _)) { zone =>
          complete(StatusCodes.OK, GetZoneResponse(zone))
        }
      } ~
        (put & monitor("Endpoint.updateZone")) {
          authenticateAndExecuteWithEntity[ZoneCommandResult, UpdateZoneInput](
            (authPrincipal, updateZoneInput) =>
              encrypt(updateZoneInput).toResult.flatMap(zoneService.updateZone(_, authPrincipal))
          ) { chg =>
            complete(StatusCodes.Accepted, chg)
          }
        } ~
        (delete & monitor("Endpoint.deleteZone")) {
          authenticateAndExecute(zoneService.deleteZone(id, _)) { chg =>
            complete(StatusCodes.Accepted, chg)
          }
        }
    } ~
    path("zones" / Segment / "details") { id =>
      (get & monitor("Endpoint.getCommonZoneDetails")) {
        authenticateAndExecute(zoneService.getCommonZoneDetails(id, _)) { zone =>
          complete(StatusCodes.OK, GetZoneDetailsResponse(zone))
        }
      }
    } ~
    path("zones" / Segment / "sync") { id =>
      (post & monitor("Endpoint.syncZone")) {
        authenticateAndExecute(zoneService.syncZone(id, _)) { chg =>
          complete(StatusCodes.Accepted, chg)
        }
      }
    } ~
    path("zones" / Segment / "changes") { id =>
      (get & monitor("Endpoint.listZoneChanges")) {
        parameters("startFrom".?, "maxItems".as[Int].?(DEFAULT_MAX_ITEMS)) {
          (startFrom: Option[String], maxItems: Int) =>
            handleRejections(invalidQueryHandler) {
              validate(
                0 < maxItems && maxItems <= DEFAULT_MAX_ITEMS,
                s"maxItems was $maxItems, maxItems must be between 0 exclusive and $DEFAULT_MAX_ITEMS inclusive"
              ) {
                authenticateAndExecute(zoneService.listZoneChanges(id, _, startFrom, maxItems)) {
                  changes =>
                    complete(StatusCodes.OK, changes)
                }
              }
            }
        }
      }
    } ~
    path("metrics" / "health" / "zonechangesfailure") {
      (get & monitor("Endpoint.listFailedZoneChanges")) {
        parameters("startFrom".as[Int].?(0), "maxItems".as[Int].?(DEFAULT_MAX_ITEMS)) {
          (startFrom: Int, maxItems: Int) =>
            handleRejections(invalidQueryHandler) {
              validate(
                0 < maxItems && maxItems <= DEFAULT_MAX_ITEMS,
                s"maxItems was $maxItems, maxItems must be between 0 exclusive and $DEFAULT_MAX_ITEMS inclusive"
              ) {
                authenticateAndExecute(zoneService.listFailedZoneChanges(_, startFrom, maxItems)) {
                  changes =>
                    complete(StatusCodes.OK, changes)
                }
              }
            }
        }
      }
    } ~
    path("zones" / Segment / "acl" / "rules") { id =>
      (put & monitor("Endpoint.addZoneACLRule")) {
        authenticateAndExecuteWithEntity[ZoneCommandResult, ACLRuleInfo](
          (authPrincipal, rule) => zoneService.addACLRule(id, rule, authPrincipal)
        ) { chg =>
          complete(StatusCodes.Accepted, chg)
        }
      } ~
        (delete & monitor("Endpoint.deleteZoneACLRule")) {
          authenticateAndExecuteWithEntity[ZoneCommandResult, ACLRuleInfo](
            (authPrincipal, rule) => zoneService.deleteACLRule(id, rule, authPrincipal)
          ) { chg =>
            complete(StatusCodes.Accepted, chg)
          }
        }
    }

  /**
    * Important!  Will encrypt the key on the zone if a connection is present
    * @param connectZoneInput/updateZoneInput The zone input to be encrypted
    * @return A new zone with the connection encrypted, or the same zone if not connection;
    *         an InvalidRequest if a supplied key carries an encrypted prefix but is not a valid encrypted value
    */
  private def encrypt(connectZoneInput: ConnectZoneInput): Either[Throwable, ConnectZoneInput] =
    encryptConnections(connectZoneInput.connection, connectZoneInput.transferConnection).map {
      case (conn, transferConn) =>
        connectZoneInput.copy(connection = conn, transferConnection = transferConn)
    }

  private def encrypt(updateZoneInput: UpdateZoneInput): Either[Throwable, UpdateZoneInput] =
    encryptConnections(updateZoneInput.connection, updateZoneInput.transferConnection).map {
      case (conn, transferConn) =>
        updateZoneInput.copy(connection = conn, transferConnection = transferConn)
    }

  private def encryptConnections(
      connection: Option[ZoneConnection],
      transferConnection: Option[ZoneConnection]
  ): Either[Throwable, (Option[ZoneConnection], Option[ZoneConnection])] =
    try {
      Right((connection.map(_.encrypted(crypto)), transferConnection.map(_.encrypted(crypto))))
    } catch {
      // Deliberately generic so no detail about the ciphertext is revealed to the caller
      case _: GeneralSecurityException => Left(InvalidRequest(ZoneRoute.InvalidConnectionKeyMessage))
    }

  // TODO: This is duplicated across routes.  Leaving duplicated until we upgrade our json serialization
  private val invalidQueryHandler = RejectionHandler
    .newBuilder()
    .handle {
      case ValidationRejection(msg, _) =>
        complete(StatusCodes.BadRequest, msg)
    }
    .result()
}
