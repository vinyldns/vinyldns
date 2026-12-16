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
