FROM busybox:1.37
COPY volumes/ /volumes/
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /volumes/api/kong-entrypoint.sh /entrypoint.sh
CMD sh -c 'set -e; \
rm -rf /shared/volumes /shared/entrypoint.sh; \
mkdir -p /shared/volumes; \
cp -a /volumes/. /shared/volumes/; \
cp /entrypoint.sh /shared/entrypoint.sh; \
echo "config-init: copied $(find /volumes -type f | wc -l) file(s)"; \
cd /volumes && find . | while read -r p; do \
  if [ -f "/volumes/$p" ]; then \
    [ -f "/shared/volumes/$p" ] || { echo "ERROR: config-init: /shared/volumes/$p is not a file"; exit 1; }; \
  else \
    [ -d "/shared/volumes/$p" ] || { echo "ERROR: config-init: /shared/volumes/$p missing"; exit 1; }; \
  fi; \
done; \
echo "config-init: integrity check passed"; \
echo "Config files copied successfully"'
