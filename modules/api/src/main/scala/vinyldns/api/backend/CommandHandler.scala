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

package vinyldns.api.backend

import cats.effect.{ContextShift, IO, Timer}
import fs2._
import fs2.concurrent.SignallingRef
import org.slf4j.LoggerFactory
import vinyldns.api.engine.{
  BatchChangeHandler,
  RecordSetChangeHandler,
  ZoneChangeHandler,
  ZoneSyncHandler
}
import vinyldns.core.domain.backend.{Backend, BackendResolver}
import vinyldns.core.domain.batch.{BatchChange, BatchChangeCommand, BatchChangeRepository}
import vinyldns.core.domain.record.{
  RecordChangeRepository,
  RecordSetChange,
  RecordSetCacheRepository,
  RecordSetRepository
}
import vinyldns.core.domain.zone._
import vinyldns.core.queue.{CommandExecutionGuard, CommandExecutionRepository, CommandMessage, MessageCount, MessageQueue}

import scala.concurrent.duration._
import vinyldns.core.notifier.AllNotifiers
import java.io.{PrintWriter, StringWriter}

object CommandHandler {

  private val logger = LoggerFactory.getLogger("vinyldns.api.backend.CommandHandler")
  private implicit val cs: ContextShift[IO] =
    IO.contextShift(scala.concurrent.ExecutionContext.global)

  /* The outcome of handling the message */
  sealed trait MessageOutcome {
    def message: CommandMessage
  }
  final case class DeleteMessage(message: CommandMessage) extends MessageOutcome
  final case class RetryMessage(message: CommandMessage) extends MessageOutcome
  final case class DeferMessage(message: CommandMessage) extends MessageOutcome

  def mainFlow(
      zoneChangeHandler: ZoneChange => IO[ZoneChange],
      recordChangeHandler: (Backend, RecordSetChange) => IO[RecordSetChange],
      missingZoneRecordChangeHandler: RecordSetChange => IO[RecordSetChange],
      zoneSyncHandler: ZoneChange => IO[ZoneChange],
      batchChangeHandler: BatchChangeCommand => IO[Option[BatchChange]],
      mq: MessageQueue,
      count: MessageCount,
      pollingInterval: FiniteDuration,
      pauseSignal: SignallingRef[IO, Boolean],
      backendResolver: BackendResolver,
      zoneRepo: ZoneRepository,
      executionRepository: CommandExecutionRepository,
      maxOpen: Int = 4
  )(implicit timer: Timer[IO]): Stream[IO, Unit] = {

    // Polls queue for message batches, connected to the signal which is toggled in the status endpoint
    val messageSource = startPolling(mq, count, pollingInterval).pauseWhen(pauseSignal)

    // Increase timeouts for zone syncs and creates as they can take 10s of minutes
    val increaseTimeoutWhenSyncing = changeVisibilityTimeoutWhenSyncing(mq)

    val changeRequestProcessor =
      processChangeRequests(
        zoneChangeHandler,
        recordChangeHandler,
        missingZoneRecordChangeHandler,
        zoneSyncHandler,
        batchChangeHandler,
        backendResolver,
        zoneRepo,
        new CommandExecutionGuard(executionRepository)
      )

    // Delete messages from message queue when complete
    val updateQueue = messageSink(mq)

    // concurrently run 4 message batches, so we can have 40 messages max running concurrently
    def flow(): Stream[IO, Unit] =
      messageSource
        .map(
          _.observe(increaseTimeoutWhenSyncing)
            .through(changeRequestProcessor)
            .through(updateQueue)
        )
        .parJoin(maxOpen)
        .handleErrorWith { error =>
          val errorMessage = new StringWriter
          error.printStackTrace(new PrintWriter(errorMessage))
          logger.error(s"Encountered unexpected error in main flow. Error: ${errorMessage.toString.replaceAll("\n",";").replaceAll("\t"," ")}")

          // just continue, the flow should never stop unless explicitly told to do so
          flow()
        }

    flow()
  }

  /* Polls Message Queue for messages */
  def startPolling(mq: MessageQueue, count: MessageCount, pollingInterval: FiniteDuration)(
      implicit timer: Timer[IO]
  ): Stream[IO, Stream[IO, CommandMessage]] = {

    def pollingStream(): Stream[IO, Stream[IO, CommandMessage]] =
      // every delay duration, we poll
      Stream
        .fixedDelay[IO](pollingInterval)
        .evalMap[IO, Chunk[CommandMessage]] { _ =>
          // get the messages from the queue, transform them to a Chunk of messages
          mq.receive(count).map(msgs => Chunk(msgs: _*))
        }
        .map {
          // Need to produce a stream of streams so we can run "batches" in parallel
          Stream.chunk(_).covary[IO]
        }
        .handleErrorWith { error =>
          // on error, we make sure we still continue; should only stop when the app stops
          // or processing is disabled
          val errorMessage = new StringWriter
          error.printStackTrace(new PrintWriter(errorMessage))
          logger.error(s"Encountered error polling message queue. Error: ${errorMessage.toString.replaceAll("\n",";").replaceAll("\t"," ")}")

          // just keep going on the stream
          pollingStream()
        }

    pollingStream()
  }

  /* We should only change visibility timeout for zone syncs and creates, which could take minutes */
  def changeVisibilityTimeoutWhenSyncing(mq: MessageQueue): Pipe[IO, CommandMessage, Unit] =
    _.evalMap[IO, Any] { message =>
      message.command match {
        case sync: ZoneChange
            if sync.changeType == ZoneChangeType.Sync || sync.changeType == ZoneChangeType.AutomatedSync || sync.changeType == ZoneChangeType.Create =>
          logger.info(s"Updating visibility timeout for zone change; changeId=${sync.id}")
          mq.changeMessageTimeout(message, 1.hour)

        case _ =>
          // do not change visibility for all other change types
          IO.unit
      }
    }.as(())

  /* Actually processes a change request */
  def processChangeRequests(
      zoneChangeProcessor: ZoneChange => IO[ZoneChange],
      recordChangeProcessor: (Backend, RecordSetChange) => IO[RecordSetChange],
      missingZoneRecordChangeProcessor: RecordSetChange => IO[RecordSetChange],
      zoneSyncProcessor: ZoneChange => IO[ZoneChange],
      batchChangeProcessor: BatchChangeCommand => IO[Option[BatchChange]],
      backendResolver: BackendResolver,
      zoneRepo: ZoneRepository,
      executionGuard: CommandExecutionGuard
  ): Pipe[IO, CommandMessage, MessageOutcome] =
    _.evalMap[IO, MessageOutcome] { message =>
      def dispatch: IO[MessageOutcome] = message.command match {
        // Zone creation bypasses repository validation as zone does not exist in DB
        case sync: ZoneChange if sync.changeType == ZoneChangeType.Create =>
          outcomeOf(message)(zoneSyncProcessor(sync))

        // Validate zone existence before processing sync/auto-sync operations
        case sync: ZoneChange
            if sync.changeType == ZoneChangeType.Sync || sync.changeType == ZoneChangeType.AutomatedSync =>
          zoneRepo.getZone(sync.zone.id).flatMap {
            case None =>
              logger.warn(
                s"Recording zone sync ${sync.id} as failed: zone ${sync.zone.id} not found in repository"
              )
              outcomeOf(message)(zoneChangeProcessor(sync))
            case Some(trustedZone) =>
              val syncZone = trustedZone.copy(
                status = sync.zone.status,
                updated = sync.zone.updated
              )
              outcomeOf(message)(zoneSyncProcessor(sync.copy(zone = syncZone)))
          }

        case zoneChange: ZoneChange =>
          outcomeOf(message)(zoneChangeProcessor(zoneChange))

        // Validate zone existence and use authoritative zone configuration for record operations
        case rcr: RecordSetChange =>
          zoneRepo.getZone(rcr.zone.id).flatMap {
            case None =>
              logger.warn(
                s"Failing RecordSetChange ${rcr.id}: zone ${rcr.zone.id} not found in repository"
              )
              outcomeOf(message)(missingZoneRecordChangeProcessor(rcr))
            case Some(trustedZone) =>
              outcomeOf(message)(recordChangeProcessor(backendResolver.resolve(trustedZone), rcr.copy(zone = trustedZone)))
          }

        case bcc: BatchChangeCommand =>
          outcomeOf(message)(batchChangeProcessor(bcc))
      }
      message.authenticatedIdentity match {
        case Some(identity) if identity.commandId == message.command.id =>
          executionGuard
            .execute(identity)(IO.suspend(dispatch)) {
              case DeleteMessage(_) => true
              case RetryMessage(_) => false
              case DeferMessage(_) => false
            }
            .map {
              case CommandExecutionGuard.Executed(outcome) => outcome
              case CommandExecutionGuard.InProgress => DeferMessage(message)
              case CommandExecutionGuard.AlreadyCompleted =>
                logger.info(s"Discarding completed queue command ${identity.commandId}")
                DeleteMessage(message)
              case CommandExecutionGuard.IdentityConflict =>
                logger.error(
                  s"Discarding queue command ${identity.commandId}: signed command ID reused with different content"
                )
                DeleteMessage(message)
            }
            .handleErrorWith { error =>
              logger.warn(
                s"Queue execution guard failed for command ${identity.commandId}; retrying this message",
                error
              )
              IO.pure(RetryMessage(message))
            }
        case _ =>
          logger.error(
            s"Discarding unauthenticated queue message ${message.id.value}: " +
              s"commandType=${message.command.getClass.getSimpleName}, commandId=${message.command.id}"
          )
          IO.pure(DeleteMessage(message))
      }
    }

  def outcomeOf[A](message: CommandMessage)(p: => IO[A]): IO[MessageOutcome] =
    IO.pure(logger.info(s"Running change request $message"))
      .flatMap(_ => p)
      .map { _ =>
        logger.info(s"Successfully completed processing of message $message")
        DeleteMessage(message)
      }
      .attempt
      .map {
        case Left(e) =>
          val errorMessage = new StringWriter
          e.printStackTrace(new PrintWriter(errorMessage))
          logger.warn(s"Failed processing message need to retry; $message. Error: ${errorMessage.toString.replaceAll("\n",";").replaceAll("\t"," ")}")
          RetryMessage(message)
        case Right(ok) => ok
      }

  /* On success, delete the message; on failure retry */
  def messageSink(mq: MessageQueue): Pipe[IO, MessageOutcome, Unit] =
    _.evalMap[IO, Any] {
      case DeleteMessage(msg) =>
        mq.remove(msg)
      case RetryMessage(msg) =>
        // Nothing to do here, the message will be retried after visibility timeout
        logger.error(s"Message failed, retrying; $msg")
        mq.requeue(msg)
      case DeferMessage(msg) =>
        mq.changeMessageTimeout(msg, 1.minute)
    }.as(())

  def run(
           mq: MessageQueue,
           msgsPerPoll: MessageCount,
           processingSignal: SignallingRef[IO, Boolean],
           pollingInterval: FiniteDuration,
           zoneRepo: ZoneRepository,
           zoneChangeRepo: ZoneChangeRepository,
           recordSetRepo: RecordSetRepository,
           recordChangeRepo: RecordChangeRepository,
           recordSetCacheRepo: RecordSetCacheRepository,
           batchChangeRepo: BatchChangeRepository,
           notifiers: AllNotifiers,
           backendResolver: BackendResolver,
           maxZoneSize: Int,
           executionRepository: CommandExecutionRepository
  )(implicit timer: Timer[IO]): IO[Unit] = {
    // Handlers for each type of change request
    val zoneChangeHandler =
      ZoneChangeHandler(zoneRepo, zoneChangeRepo, recordSetRepo, recordSetCacheRepo)
    val recordChangeHandler =
      RecordSetChangeHandler(recordSetRepo, recordChangeRepo,recordSetCacheRepo, batchChangeRepo )
    val missingZoneRecordChangeHandler =
      (change: RecordSetChange) =>
        RecordSetChangeHandler.failMissingZone(recordChangeRepo, batchChangeRepo, change)
    val zoneSyncHandler =
      ZoneSyncHandler(
        recordSetRepo,
        recordChangeRepo,
        recordSetCacheRepo,
        zoneChangeRepo,
        zoneRepo,
        backendResolver,
        maxZoneSize
      )
    val batchChangeHandler =
      BatchChangeHandler(batchChangeRepo, notifiers)

    CommandHandler
      .mainFlow(
        zoneChangeHandler,
        recordChangeHandler,
        missingZoneRecordChangeHandler,
        zoneSyncHandler,
        batchChangeHandler,
        mq,
        msgsPerPoll,
        pollingInterval,
        processingSignal,
        backendResolver,
        zoneRepo,
        executionRepository
      )
      .compile
      .drain
  }
}
