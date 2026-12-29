ARG VINYLDNS_BASE_VERSION=latest

# Build VinylDNS API if the JAR doesn't already exist
FROM vinyldns/build:base-build as base-build

ARG DOCKERFILE_PATH="test/api/integration"
COPY "${DOCKERFILE_PATH}/application.conf" /opt/vinyldns/conf/
COPY . /build/
WORKDIR /build

##  Run the build if we don't already have a vinyldns-api.jar
ARG SKIP_API_BUILD="false"
RUN if [ -f artifacts/vinyldns-api.jar ]; then cp artifacts/vinyldns-api.jar /opt/vinyldns; fi && \
    if [ ! -f /opt/vinyldns/vinyldns-api.jar ] && [ "$SKIP_API_BUILD" == "false" ]; then \
      env SBT_OPTS="-Xmx2G -Xms512M -Xss2M -XX:MaxMetaspaceSize=2G" \
      sbt -Dbuild.scalafmtOnCompile=false -Dbuild.lintOnCompile=false ";project api;coverageOff;assembly" \
      && cp artifacts/vinyldns-api.jar /opt/vinyldns/; \
    fi

# Build the testing image, copying data from `base-build`
FROM vinyldns/build:base-test-integration-${VINYLDNS_BASE_VERSION}
SHELL ["/bin/bash","-c"]
ARG DOCKERFILE_PATH
COPY --from=base-build /opt/vinyldns /opt/vinyldns
COPY utils/manage_vinyldns_zones_bind_api.py utils/

# Start create zones api
RUN pip install --no-cache-dir fastapi uvicorn "pydantic[email]" --ignore-installed --force-reinstall --no-warn-script-location

RUN sed -i '/if \[\[ \$START_BIND -eq 1 \]\]; then/a\
         \  echo -n "Starting create zones API.." & python3 utils/manage_vinyldns_zones_bind_api.py &' /initialize.sh

# sbt ';verify' runs in this stage and triggers frontend npmTest.
# Install modern Node/npm here so vitest/rollup run with a compatible runtime.
ARG NODE_MAJOR=22
RUN apt-get update && \
  curl -fsSL https://deb.nodesource.com/setup_${NODE_MAJOR}.x | bash - && \
  apt-get install -y nodejs && \
  node --version && npm --version && \
  rm -rf /var/lib/apt/lists/*

# Copy the project contents
COPY . /build/
WORKDIR /build

# Create log files before startup to avoid tail race.
RUN mkdir -p /localstack && touch /localstack/localstack.log /opt/vinyldns/vinyldns.log

# Local bind server files
COPY quickstart/bind9/etc/named.conf.* /etc/bind/
COPY quickstart/bind9/zones/ /var/bind/
RUN named-checkconf

ENV RUN_SERVICES="all"
