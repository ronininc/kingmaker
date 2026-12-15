# Supply an approved Node >=22 OCI image pinned by digest, not a mutable tag.
ARG NODE_IMAGE
FROM ${NODE_IMAGE}
WORKDIR /opt/studio-crm
COPY --chown=65532:65532 worker.mjs protocol.mjs ./
USER 65532:65532
ENTRYPOINT ["node", "/opt/studio-crm/worker.mjs"]
