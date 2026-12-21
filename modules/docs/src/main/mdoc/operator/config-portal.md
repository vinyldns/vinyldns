---
layout: docs
title: "Portal Configuration Guide"
section: "operator_menu"
---

# Portal Configuration Guide
The portal configuration is much smaller than the API Server.

**Note: Unlike the API server, not all configuration resides under a `vinyldns` namespace.**

## Configuration
- [Database Configuration](#database-configuration)
- [Authentication](#authentication)
- [LDAP](#ldap)
- [OIDC](#oidc)
- [User Sync](#user-sync)
- [Cryptography](#cryptography-settings)
- [Custom Links](#custom-links)
- [Additional Configuration Settings](#additional-configuration-settings)
- [Full Example Config](#full-example-config)

## Database Configuration
VinylDNS supports a MySQL backend (see [API Database Configuration](config-api.html#database-configuration)).

Follow the [MySQL Setup Guide](setup-mysql.html) first to get the values you need to configure here.

The Portal uses the following tables:

* `user`
* `userChanges`

Note that the user table is shared between the API and the portal, and *must* be configured with
the same values in both configs:

```yaml
vinyldns {

  # this list should include only the datastores being used by your portal instance (user and userChange repo)
  data-stores = ["mysql"]
  
  mysql {
    
    # this is the path to the mysql provider. This should not be edited
    # from the default in reference.conf
    class-name = "vinyldns.mysql.repository.MySqlDataStoreProvider"
    
    settings {
      # the name of the database, recommend to leave this as is
      name = "vinyldns"
      
      # the jdbc driver, recommended to leave this as is
      driver = "org.mariadb.jdbc.Driver"
  
      # the URL used to create the schema, typically this will be without the "database" name
      migration-url = "jdbc:mariadb://localhost:19002/?user=root&password=pass&useMysqlMetadata=true"
  
      # the main connection URL
      url = "jdbc:mariadb://localhost:19002/vinyldns?user=root&password=pass&useMysqlMetadata=true"
  
      # the user to connect to MySQL
      user = "root"
  
      # the password to connect to MySQL
      password = "pass"
  
      ## see https://github.com/brettwooldridge/HikariCP for more detail on the following fields
      # the maximum number of connections to scale the connection pool to
      maximum-pool-size = 20
  
      # the maximum number of milliseconds to wait for a connection from the connection pool
      connection-timeout-millis = 1000
      
      # the minimum number of idle connections that HikariCP tries to maintain in the pool
      minimum-idle = 10
            
      # the maximum number of milliseconds that a connection is can sit idle in the pool
      idle-timeout = 10000
  
      # The max lifetime of a connection in a pool.  Should be several seconds shorter than the database imposed connection time limit
      max-lifetime = 600000
      
      # controls whether JMX MBeans are registered
      register-mbeans = true
      
      # my-sql-properties allows you to include any additional mysql performance settings you want.
      # Note that the properties within my-sql-properties must be camel case!
      # see https://github.com/brettwooldridge/HikariCP/wiki/MySQL-Configuration for guidance
      my-sql-properties {
        prepStmtCacheSize = 300
        prepStmtCacheSqlLimit = 2048
        cachePrepStmts = true
        useServerPrepStmts = true
        rewriteBatchedStatements = true
      }
    }
    
    repositories {
      # all repositories with config sections here will be enabled in mysql
      user {
      # no additional settings for repositories enabled in mysql
      }
    }
  }
}
```

## Authentication
VinylDNS supports two authentication methods:

- **LDAP** - Traditional LDAP-based authentication against a directory service
- **OIDC** - OpenID Connect authentication via an identity provider (e.g., Azure AD)

When OIDC is enabled (`oidc.enabled = true`), LDAP configuration is only required if LDAP is also being used
for user sync. When OIDC is disabled, LDAP is required for authentication.

## LDAP
Be sure to follow the [LDAP Setup Guide](setup-ldap.html) first to get the values you need to configure here.

LDAP configuration connects VinylDNS to your Directory where user information is stored. LDAP is required when
OIDC is disabled, or when using LDAP as the [user sync](#user-sync) provider.

```yaml
LDAP {
  # The name of the user to connect VinylDNS to LDAP
  user = "test"

  # The password for the user to connect VinylDNS to LDAP
  password = "test"

  # The domain for the user connecting VinylDNS to LDAP
  domain = "test"

  # One or more search bases to find users.  If users come from multiple domains, list them here
  searchBase = [
    {organization = "someDomain", domainName = "DC=test,DC=test,DC=com"},
    {organization = "anotherDomain", domainName = "DC=test,DC=com"}
  ]

  # Connection information to LDAP
  context {
    initialContextFactory = "com.sun.jndi.ldap.LdapCtxFactory"
    securityAuthentication = "simple"

    # Set this to point to your LDAP
    providerUrl = "ldaps://somedomain.com:9999"
  }
}
```

## OIDC
OpenID Connect (OIDC) enables authentication via an external identity provider. When enabled, LDAP is no longer
required for authentication (though it may still be used for [user sync](#user-sync)).

OIDC requires the following configuration. The `tenant-id`, `client-id`, and `secret` are required when OIDC
is enabled or when using `graph-api` as the user sync provider.

```yaml
oidc {
  enabled = true

  # OIDC provider tenant ID
  tenant-id = ${OIDC_TENANT_ID}

  # Application client ID registered with the OIDC provider
  client-id = ${OIDC_CLIENT_ID}

  # Application client secret
  secret = ${OIDC_SECRET}

  # Display name for the OIDC client
  client-name = "vinyldns"

  # Redirect URI after authentication
  redirect-uri = "https://portal.example.com"

  # OIDC scopes to request
  scope = "openid profile email"

  # JWT claim fields used to extract user information
  jwt-username-field = "onpremisessamaccountname"
  jwt-firstname-field = "givenname"
  jwt-lastname-field = "surname"
  jwt-email-field = "email"

  # OIDC provider endpoints
  authorization-endpoint = ${OIDC_AUTH_ENDPOINT}
  token-endpoint = ${OIDC_TOKEN_ENDPOINT}
  jwks-endpoint = ${OIDC_JWKS_ENDPOINT}
  logout-endpoint = ${OIDC_LOGOUT_ENDPOINT}
}
```

## User Sync
VinylDNS can periodically sync its user database against an external directory to lock accounts that no longer
exist. This is configured via the `user-sync` block.

The `user-sync.provider` setting determines which sync method to use:

| Provider | Description |
|----------|-------------|
| `"none"` | Default. Falls back to `LDAP.user-sync.enabled` for backward compatibility. |
| `"ldap"` | Syncs users against LDAP. Requires LDAP configuration. |
| `"graph-api"` | Syncs users via the Microsoft Graph API. Requires OIDC configuration (`tenant-id`, `client-id`, `secret`). |

```yaml
user-sync {
  # Provider: "ldap", "graph-api", or "none"
  provider = "none"

  # How often to run the sync (in hours). Default is 24.
  polling-interval-hours = 24

  graph-api {
    # The Graph API user attribute to match against VinylDNS usernames
    # Default: "onPremisesSamAccountName"
    username-attribute = "onPremisesSamAccountName"

    # Optional. When set, disabled accounts whose "employeeType" equals this value
    # are treated as service accounts and are NOT locked, since service accounts are
    # commonly disabled for interactive sign-in while still in active use. Leave unset
    # to lock every disabled account (default behavior). The comparison is
    # case-sensitive; surrounding whitespace is ignored.
    # service-account-employee-type = "S"
  }
}
```

### Legacy LDAP User Sync
For backward compatibility, when `user-sync.provider` is set to `"none"`, VinylDNS falls back to the legacy
LDAP sync configuration:

```yaml
LDAP {
  user-sync {
    enabled = true   # Default: false
    hours-polling-interval = 12  # Default: 24
  }
}
```

New deployments should use `user-sync.provider` instead of the legacy `LDAP.user-sync` settings.

## Cryptography Settings
The Portal encrypts user secrets at rest using the same mechanism as the API server.

**Note: It is extremely important that these settings match the API server, otherwise the API server will not
be able to decrypt user secrets and your installation will fail!**

Cryptography is _pluggable_, meaning you can bring your own crypto with you.  All that is required is to provide an
implementation of [CryptoAlgebra](https://github.com/vinyldns/vinyldns/blob/master/modules/core/src/main/scala/vinyldns/core/crypto/CryptoAlgebra.scala)
using a crypto library of choice.  The default implementation is `NoOpCrypto`, which does not do any encryption (not recommended for production).

The following are the configuration settings for crypto.  Notice here the _only_ thing we see is the `type`.  The `type`
is the fully qualified class name for the `CryptoAlgebra` you will be using.  If your crypto implementation requires
additional settings, they will be configured inside the `crypto` element, adjacent to the `type`.

```yaml
crypto {
  type = "vinyldns.core.crypto.NoOpCrypto"
}
```

### Upgrading JavaCrypto

`JavaCrypto` requires a 256-bit secret (64 hexadecimal characters). Existing 128- or 192-bit keys now
prevent startup. Deployments using `NoOpCrypto` are unaffected.

Before upgrading a deployment that uses a shorter key:

1. Pause writes and back up the encrypted data and crypto configuration.
2. Keep the original key and a reader that supports it available. Using a controlled migration process,
   decrypt stored user secrets and zone connection / transfer TSIG keys with the original key, then
   re-encrypt the plaintext with a new 256-bit key. Passing existing `ENC:` values to `encrypt()` does
   not re-encrypt them. No migration tool is included.
3. Verify the migrated values with the new key before switching `CRYPTO_SECRET` on all API and portal
   instances together. Retain the backup and original key for recovery. Changing `CRYPTO_SECRET`
   alone leaves existing encrypted values unreadable.

CBC decryption now removes only trailing NUL padding from the old encoding. Earlier releases also
trimmed leading and trailing whitespace; spaces, tabs and newlines are now preserved, including in
existing stored values. Review consumers that relied on that trimming and explicitly normalize any
affected secrets during migration rather than relying on decryption to change their contents.

### JavaCrypto ciphertext format

`JavaCrypto` encrypts new values with AES-256-GCM (authenticated encryption) and stores them as
`ENC:v2:<base64(IV || ciphertext || tag)>`. Values written by earlier releases
(`ENC:<base64(IV || AES-CBC ciphertext)>`) can still be decrypted, but are not automatically migrated.
Values passed through with the `ENC:` prefix remain in the legacy format until explicitly decrypted
and re-encrypted from plaintext. Custom zone connection additions and changes are disabled on
`version-0.22.2-beta.1`, so stored TSIG keys require a separate migration process; ordinary zone saves
do not convert them to GCM.

Any modification of an `ENC:v2:` value is detected, and all decryption failures surface as the same generic error.
At the crypto layer, `ENC:v2:` values must authenticate against the configured secret, while legacy
`ENC:` values are checked for structure only and are NOT authenticated. Malformed values supplied as
zone connection keys receive `400 Bad Request`. Structurally valid ciphertext does not bypass the
separate restriction on adding or changing custom zone connections.

Because older releases cannot read `ENC:v2:` values, upgrade the API and the portal together and do not roll back to an
older release once new values have been written.

## Custom Links
Custom links display either on the nav bar once logged in, or on the log in screen.  These links are useful to point
to internal documentation and procedures.  For example, how to raise certain tickets with engineering, or
internal slack channels.

```yaml
# an array of links
links = [
  {
    # indicates that this link should be display on the sidebar once logged in
    displayOnSidebar = true

    # display this link also on the login screen
    displayOnLoginScreen = true

    # text to display for the link
    title = "API Documentation"

    # the hyperlink address being linked to
    href = "https://vinyldns.io"

    # a fa icon to display
    icon = "fa fa-file-text-o"
  }
]
```

## Additional Configuration Settings

### Play Secret
The play secret must be set to a secret value, and should be an environment variable

```yaml
# See https://www.playframework.com/documentation/latest/ApplicationSecret for more details.
play.http.secret.key = "vinyldnsportal-change-this-for-production"
```

### Play Allowed Hosts Filter
Play provides a filter that lets you configure which hosts can access your application. The filter introduces a 
whitelist of allowed hosts and sends a 400 (Bad Request) response to all requests with a host that do not match 
the whitelist.

```yaml
# See https://www.playframework.com/documentation/2.8.x/AllowedHostsFilter for more details.
# Note: allowed = ["."] matches all hosts hence would not be recommended in a production environment.
play.filters.hosts {
  allowed = ["."]
}
```

### Test Login
The test login should not be used for production environments.  It is useful to tinker with VinylDNS.  If this
setting is true, then you can login with `testuser` and `testpassword`.  Logging in using the `testuser` will _not_
contact LDAP.

`portal.test_login = false`

### HTTP Port
The HTTP Port that the Portal server will bind to

`http.port=9001`

### Portal URL
Necessary to preview the metadata while sharing the portal link to social media

`portal.vinyldns.url = "http://localhost:9001"`

### Shared Zones Display / Record Owner Selection
Necessary to enable shared zones submission and record ownership

`shared-display-enabled = true`

### Batch Change Limit
How many changes are allowable in a single DNS change request

`batch-change-limit = 1000`

### Manual Review Enabled
Triggers the manual review process for certain DNS requests

`manual-batch-review-enabled = true`

### Scheduled Changes
Allows users to schedule changes to be run sometime in the future

`scheduled-changes-enabled = true`

## Full Example Config
```yaml
# This is the main configuration file for the application.
# ~~~~~

# Secret key
# ~~~~~
# The secret key is used to secure cryptographics functions.
#
# This must be changed for production, but we recommend not changing it in this file.
#
# See https://www.playframework.com/documentation/latest/ApplicationSecret for more details.
play.http.secret.key = "vinyldnsportal-change-this-for-production"

# See https://www.playframework.com/documentation/2.8.x/AllowedHostsFilter for more details.
# Note: allowed = ["."] matches all hosts hence would not be recommended in a production environment.
play.filters.hosts {
  allowed = ["."]
}

# The application languages
# ~~~~~
play.i18n.langs = [ "en" ]
portal.vinyldns.backend.url = "http://vinyldns-api:9000"
portal.vinyldns.url = "http://localhost:9001"
portal.test_login = false

# configuration for the users and groups store
data-stores = ["mysql"]

mysql {
  class-name = "vinyldns.mysql.repository.MySqlDataStoreProvider"

  settings {
    name = "vinyldns"
    driver = "org.mariadb.jdbc.Driver"
    migration-url = "jdbc:mariadb://localhost:19002/?user=root&password=pass&useMysqlMetadata=true"
    url = "jdbc:mariadb://localhost:19002/vinyldns?user=root&password=pass&useMysqlMetadata=true"
    user = "root"
    password = "pass"
    maximum-pool-size = 20
    minimum-idle = 10
    connection-timeout-millis = 1000
    idle-timeout = 10000
    max-lifetime = 600000
    register-mbeans = true
    my-sql-properties {
      prepStmtCacheSize = 300
      prepStmtCacheSqlLimit = 2048
      cachePrepStmts = true
      useServerPrepStmts = true
      rewriteBatchedStatements = true
    }
  }

  repositories {
    user {
    }
  }
}

# LDAP configuration (required when OIDC is disabled, or when using LDAP user sync)
LDAP {
  user = "cn=admin,dc=example,dc=com"
  password = "secret"
  domain = "EXAMPLE"
  searchBase = [
    {organization = "example", domainName = "DC=example,DC=com"}
  ]
  context {
    initialContextFactory = "com.sun.jndi.ldap.LdapCtxFactory"
    securityAuthentication = "simple"
    providerUrl = "ldaps://ldap.example.com:636"
  }
}

# OIDC configuration (optional, enables OpenID Connect authentication)
oidc {
  enabled = true
  tenant-id = ${OIDC_TENANT_ID}
  client-id = ${OIDC_CLIENT_ID}
  secret = ${OIDC_SECRET}
  client-name = "vinyldns"
  redirect-uri = "https://portal.example.com"
  scope = "openid profile email"
  jwt-username-field = "onpremisessamaccountname"
  jwt-firstname-field = "givenname"
  jwt-lastname-field = "surname"
  jwt-email-field = "email"
  authorization-endpoint = ${OIDC_AUTH_ENDPOINT}
  token-endpoint = ${OIDC_TOKEN_ENDPOINT}
  jwks-endpoint = ${OIDC_JWKS_ENDPOINT}
  logout-endpoint = ${OIDC_LOGOUT_ENDPOINT}
}

# User sync configuration
user-sync {
  provider = "graph-api"  # "ldap", "graph-api", or "none"
  polling-interval-hours = 24
  graph-api {
    username-attribute = "onPremisesSamAccountName"
    # service-account-employee-type = "S"  # optional; don't lock disabled service accounts
  }
}

play.filters.enabled += "play.filters.csrf.CSRFFilter"

# Expire session after 10 hours
play.http.session.maxAge = 10h

# session secure should be false in order to run properly locally, this is set properly on deployment
play.http.session.secure = false
play.http.session.httpOnly = true

crypto {
  type = "vinyldns.core.crypto.NoOpCrypto"
}

http.port = 9001

links = [
  {
    displayOnSidebar = true
    displayOnLoginScreen = true
    title = "API Documentation"
    href = "https://vinyldns.io"
    icon = "fa fa-file-text-o"
  }
]
```
