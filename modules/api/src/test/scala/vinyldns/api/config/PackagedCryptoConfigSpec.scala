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

package vinyldns.api.config

import java.io.File

import com.typesafe.config.{Config, ConfigFactory, ConfigResolveOptions}
import org.scalatest.matchers.should.Matchers
import org.scalatest.wordspec.AnyWordSpec
import vinyldns.core.crypto.{CryptoAlgebra, NoOpCrypto}

class PackagedCryptoConfigSpec extends AnyWordSpec with Matchers {

  private val repositoryRoot = Iterator
    .iterate(new File(System.getProperty("user.dir")).getCanonicalFile)(_.getParentFile)
    .takeWhile(_ != null)
    .find(directory => new File(directory, "build/docker/api/application.conf").isFile)
    .getOrElse(throw new IllegalStateException("Could not locate repository root"))

  private val resolveOptions = ConfigResolveOptions.defaults().setUseSystemEnvironment(false)
  private val dockerApplicationConfig = ConfigFactory.parseFile(
    new File(repositoryRoot, "build/docker/api/application.conf")
  )

  private def cryptoConfig(environmentValue: Option[Boolean]): Config = {
    val environment = environmentValue
      .map(value => ConfigFactory.parseString(s"VINYLDNS_ALLOW_NOOP_CRYPTO_FOR_TESTING = $value"))
      .getOrElse(ConfigFactory.empty())

    environment
      .withFallback(dockerApplicationConfig)
      .resolve(resolveOptions)
      .getConfig("vinyldns.crypto")
  }

  private def loadCrypto(environmentValue: Option[Boolean]): CryptoAlgebra =
    CryptoAlgebra.load(cryptoConfig(environmentValue)).unsafeRunSync()

  "The packaged API crypto configuration" should {
    "reject NoOpCrypto when the opt-in environment variable is absent" in {
      val config = cryptoConfig(None)

      config.hasPath("allow-insecure-noop") shouldBe false
      an[IllegalArgumentException] should be thrownBy loadCrypto(None)
    }

    "reject NoOpCrypto when the opt-in environment variable is false" in {
      val config = cryptoConfig(Some(false))

      config.getBoolean("allow-insecure-noop") shouldBe false
      an[IllegalArgumentException] should be thrownBy loadCrypto(Some(false))
    }

    "allow NoOpCrypto only when the opt-in environment variable is true" in {
      val config = cryptoConfig(Some(true))

      config.getBoolean("allow-insecure-noop") shouldBe true
      loadCrypto(Some(true)) shouldBe a[NoOpCrypto]
    }
  }
}
