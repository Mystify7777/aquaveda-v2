#!/bin/sh
set -eu

# Wait for the MongoDB service before inspecting replica-set state.
until mongosh --quiet --host mongo:27017 --eval 'db.adminCommand({ ping: 1 }).ok' >/dev/null 2>&1; do
  echo "[mongo-init] waiting for mongod"
  sleep 1
done

# rs.status() throws NotYetInitialized on a fresh volume, so catch that
# expected state explicitly. Any subsequent initialization failure remains fatal.
mongosh --quiet --host mongo:27017 --eval '
  let initialized = false;
  try {
    initialized = rs.status().ok === 1;
  } catch (error) {
    if (error.code !== 94 && !String(error).includes("NotYetInitialized")) {
      throw error;
    }
  }

  if (!initialized) {
    const result = rs.initiate({
      _id: "rs0",
      members: [{ _id: 0, host: "mongo:27017" }]
    });
    if (result.ok !== 1) {
      throw new Error("rs.initiate failed: " + JSON.stringify(result));
    }
  }
'

# Do not start the API until this member is the elected writable primary.
attempt=0
until mongosh --quiet --host mongo:27017 --eval 'db.hello().isWritablePrimary' | grep -q true; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 60 ]; then
    echo "[mongo-init] timed out waiting for rs0 primary" >&2
    exit 1
  fi
  sleep 1
done

echo "[mongo-init] rs0 primary is ready"
