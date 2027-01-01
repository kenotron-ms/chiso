# Pinned browser reuse for the experiment; only headless Chromium + gateway run.
FROM ghcr.io/m1k1o/neko/chromium:3.2.0@sha256:270face8b8111e639744fb7bcdbbf0deed227900bb89d58b2f8adfc12af8c41e
COPY --from=payload gateway /usr/local/bin/chiso-live-webrtc
COPY --from=payload public/ /prototype/public/
RUN chmod 0755 /usr/local/bin/chiso-live-webrtc && find /prototype/public -type f -exec chmod 0644 {} + && rm /etc/chromium/policies/managed/policies.json && printf '%s\n' '{"WebRtcUdpPortRange":"56100-56110","AutoplayAllowed":true,"BrowserSignin":0,"SyncDisabled":true,"PasswordManagerEnabled":false}' > /etc/chromium/policies/managed/chiso-prototype.json
USER neko
ENTRYPOINT ["/usr/local/bin/chiso-live-webrtc"]
CMD []
HEALTHCHECK --interval=5s --timeout=3s CMD curl -fsS http://127.0.0.1:18880/health || exit 1
