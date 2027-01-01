FROM ghcr.io/m1k1o/neko/chromium:3.2.0@sha256:270face8b8111e639744fb7bcdbbf0deed227900bb89d58b2f8adfc12af8c41e
COPY --from=payload gateway /usr/local/bin/chiso-govnc
COPY --from=payload public/ /prototype/public/
RUN chmod 0755 /usr/local/bin/chiso-govnc && find /prototype/public -type f -exec chmod 0644 {} + && rm /etc/chromium/policies/managed/policies.json
USER neko
ENV PROTOTYPE_CONTAINER=1
ENTRYPOINT ["/usr/local/bin/chiso-govnc"]
CMD []
HEALTHCHECK --interval=5s --timeout=3s CMD curl -fsS http://127.0.0.1:18900/health || exit 1
