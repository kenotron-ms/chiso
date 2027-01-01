FROM ghcr.io/m1k1o/neko/chromium:3.2.0@sha256:270face8b8111e639744fb7bcdbbf0deed227900bb89d58b2f8adfc12af8c41e
COPY --from=payload --chmod=0755 gateway /usr/local/bin/chiso-neko-prototype
COPY --from=payload public/ /prototype/public/
COPY gateway.conf /etc/neko/supervisord/chiso-prototype.conf
COPY chromium.conf /etc/neko/supervisord/chromium.conf
RUN chmod 0755 /usr/local/bin/chiso-neko-prototype && find /prototype/public -type f -exec chmod 0644 {} +
# The upstream image disables DevTools. Agent control uses container-private CDP.
RUN sed -i 's/"DeveloperToolsAvailability": 2/"DeveloperToolsAvailability": 1/' /etc/chromium/policies/managed/policies.json
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s CMD curl -fsS http://127.0.0.1:18880/health || exit 1
