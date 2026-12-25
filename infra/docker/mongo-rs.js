// MongoDB's health check: healthy means a primary that takes writes, with
// transactions and change streams, which need a replica set.
//
// It also sets up the single-node set, so mongod starts once. The image's
// /docker-entrypoint-initdb.d would start a second one first, on the same port,
// and the real one now and then found it taken (exit 48).
//
// The member carries the Compose service name: a client that discovers the
// topology (mongo-express, Debezium) goes to the address the set gives it, and
// `localhost` would be its own container.
const MEMBER = 'mongodb:27017';

let conf;
try {
  conf = rs.conf();
} catch (err) {
  if (err.codeName !== 'NotYetInitialized') throw err;
  rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: MEMBER }] });
}

const isPrimary = () => db.hello().isWritablePrimary;
for (let i = 0; i < 6 && !isPrimary(); i++) sleep(500);
if (!isPrimary()) quit(1);

// A volume from before the service name was used.
if (conf && conf.members[0].host !== MEMBER) {
  conf.members[0].host = MEMBER;
  conf.version += 1;
  rs.reconfig(conf);
}
