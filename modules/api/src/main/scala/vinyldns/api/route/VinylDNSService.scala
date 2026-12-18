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

import akka.http.scaladsl.model._
import akka.http.scaladsl.server._
import cats.effect.IO
import fs2.concurrent.SignallingRef
import io.prometheus.client.CollectorRegistry
import org.json4s.MappingException
import vinyldns.api.config.RuntimeVinylDNSConfig
import vinyldns.api.domain.auth.AuthPrincipalProvider
import vinyldns.api.domain.batch.BatchChangeServiceAlgebra
import vinyldns.api.domain.config.AppConfigServiceAlgebra
import vinyldns.api.domain.membership.MembershipServiceAlgebra
import vinyldns.api.domain.record.RecordSetServiceAlgebra
import vinyldns.api.domain.zone.{GenerateZoneServiceAlgebra, ZoneServiceAlgebra}
import vinyldns.core.health.HealthService

object VinylDNSService {

  import akka.http.scaladsl.server.Directives._

  implicit def validationRejectionHandler: RejectionHandler =
    RejectionHandler
      .newBuilder()
      .handle {
        case MalformedRequestContentRejection(msg, MappingException(_, _)) =>
          complete(
            HttpResponse(
              status = StatusCodes.BadRequest,
              entity = HttpEntity(ContentTypes.`application/json`, msg)
            )
          )
      }
      .handleNotFound {
        extractUnmatchedPath { p =>
          complete((StatusCodes.NotFound, s"The requested path [$p] does not exist."))
        }
      }
      .result()
}

// $COVERAGE-OFF$
class VinylDNSService(
                       val membershipService: MembershipServiceAlgebra,
    val processingDisabled: SignallingRef[IO, Boolean],
    val zoneService: ZoneServiceAlgebra,
    val appConfigService: AppConfigServiceAlgebra,
    val generateZoneService: GenerateZoneServiceAlgebra,
    val healthService: HealthService,
    val recordSetService: RecordSetServiceAlgebra,
    val batchChangeService: BatchChangeServiceAlgebra,
    val collectorRegistry: CollectorRegistry,
    authPrincipalProvider: AuthPrincipalProvider
) extends PingRoute
    with HealthCheckRoute
    with BlueGreenRoute
    with PrometheusRoute
    with VinylDNSJsonProtocol
    with RequestLogging {

  import VinylDNSService.validationRejectionHandler

  val aws4Authenticator = new Aws4Authenticator
  val vinylDNSAuthenticator: VinylDNSAuthenticator =
    new ProductionVinylDNSAuthenticator(
      aws4Authenticator,
      authPrincipalProvider,
      RuntimeVinylDNSConfig.current.crypto
    )

  val zoneRoute: Route =
    new ZoneRoute(
      zoneService,
      generateZoneService,
      vinylDNSAuthenticator,
      RuntimeVinylDNSConfig.current.crypto
    ).getRoutes
  val recordSetRoute: Route =
    new RecordSetRoute(recordSetService, vinylDNSAuthenticator).getRoutes
  val membershipRoute: Route =
    new MembershipRoute(membershipService, vinylDNSAuthenticator).getRoutes
  val batchChangeRoute: Route =
    new BatchChangeRoute(
      batchChangeService,
      vinylDNSAuthenticator,
      RuntimeVinylDNSConfig.manualReviewConfig
    ).getRoutes
  val appConfigRoute: Route =
    new AppConfigRoute(appConfigService, vinylDNSAuthenticator).getRoutes
  val statusRoute: Route =
    new StatusRoute(
      RuntimeVinylDNSConfig.current.serverConfig,
      vinylDNSAuthenticator,
      processingDisabled
    ).getRoutes

  val unloggedUris = Seq(
    Uri.Path("/health"),
    Uri.Path("/color"),
    Uri.Path("/ping"),
    Uri.Path("/metrics/prometheus")
  )
  val unloggedRoutes: Route = healthCheckRoute ~ pingRoute ~ colorRoute(
    RuntimeVinylDNSConfig.current.serverConfig.color
  ) ~ prometheusRoute

  val allRoutes: Route = unloggedRoutes ~
    batchChangeRoute ~
    zoneRoute ~
    recordSetRoute ~
    membershipRoute ~
    appConfigRoute ~
    statusRoute

  val vinyldnsRoutes: Route = logRequestResult(requestLogger(unloggedUris))(allRoutes)

  val routes: Route =
    injectTrackingId {
      handleExceptions(loggingExceptionHandler) {
        handleRejections(validationRejectionHandler)(vinyldnsRoutes)
      }
    }
}
// $COVERAGE-ON$
