#!/bin/sh
set -eu

# Initialize a one-member rs0 replica set using the Compose network address.
# Safe to run repeatedly against the persisted MongoDB volume.
until mongosh --quiet --host mongo:27017 --eval 'db.adminCommand({ ping: 1 }).ok' >/dev/null 2>&1; do
  echo "[mongo-init] waiting for mongod"
  sleep 1
done

mongosh --quiet --host mongo:27017 --eval '
  const status = rs.status();
  if (status.ok !== 1) {
    try {
      rs.initiate({
        _id: "rs0",
        members: [{ _id: 0, host: "mongo:27017" }]
      });
    } catch (error) {
      if (!String(error).includes("already initialized")) throw error;
    }
  }
'

until mongosh --quiet --host mongo:27017 --eval 'db.hello().isWritablePrimary' | grep -q true; do
  echo "[mongo-init] waiting for rs0 primary election"
  sleep 1
done

echo "[mongo-init] rs0 primary is ready"
