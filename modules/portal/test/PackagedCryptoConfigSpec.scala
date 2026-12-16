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

import java.io.File
import scala.util.Try

import com.typesafe.config.{Config, ConfigFactory, ConfigResolveOptions}
import org.junit.runner.RunWith
import org.specs2.mutable.Specification
import org.specs2.runner.JUnitRunner
import vinyldns.core.crypto.{CryptoAlgebra, NoOpCrypto}

@RunWith(classOf[JUnitRunner])
class PackagedCryptoConfigSpec extends Specification {

  private val repositoryRoot = Iterator
    .iterate(new File(System.getProperty("user.dir")).getCanonicalFile)(_.getParentFile)
    .takeWhile(_ != null)
    .find(directory => new File(directory, "build/docker/portal/application.conf").isFile)
    .getOrElse(throw new IllegalStateException("Could not locate repository root"))

  private val resolveOptions = ConfigResolveOptions.defaults().setUseSystemEnvironment(false)
  private val dockerApplicationConfig = ConfigFactory.parseFile(
    new File(repositoryRoot, "build/docker/portal/application.conf")
  )
  private val portalReferenceConfig = ConfigFactory.parseFile(
    new File(repositoryRoot, "modules/portal/conf/reference.conf")
  )
  private val packagedConfig = dockerApplicationConfig.withFallback(portalReferenceConfig)

  private def cryptoConfig(environmentValue: Option[Boolean]): Config = {
    val environment = environmentValue
      .map(value => ConfigFactory.parseString(s"VINYLDNS_ALLOW_NOOP_CRYPTO_FOR_TESTING = $value"))
      .getOrElse(ConfigFactory.empty())

    environment.withFallback(packagedConfig).resolve(resolveOptions).getConfig("crypto")
  }

  private def loadCrypto(environmentValue: Option[Boolean]): CryptoAlgebra =
    CryptoAlgebra.load(cryptoConfig(environmentValue)).unsafeRunSync()

  "The packaged portal crypto configuration" should {
    "reject NoOpCrypto when the opt-in environment variable is absent" in {
      val config = cryptoConfig(None)

      config.hasPath("allow-insecure-noop") must beFalse
      Try(loadCrypto(None)).failed.get must beAnInstanceOf[IllegalArgumentException]
    }

    "reject NoOpCrypto when the opt-in environment variable is false" in {
      val config = cryptoConfig(Some(false))

      config.getBoolean("allow-insecure-noop") must beFalse
      Try(loadCrypto(Some(false))).failed.get must beAnInstanceOf[IllegalArgumentException]
    }

    "allow NoOpCrypto only when the opt-in environment variable is true" in {
      val config = cryptoConfig(Some(true))

      config.getBoolean("allow-insecure-noop") must beTrue
      loadCrypto(Some(true)) must beAnInstanceOf[NoOpCrypto]
    }
  }
}
