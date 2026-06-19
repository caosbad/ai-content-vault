import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";

const db = new Database(":memory:");
sqliteVec.load(db);
console.log("vec_version:", db.prepare("SELECT vec_version() AS v").get().v);

// Implicit rowid table — most robust with vec0 0.1.x
db.exec("CREATE VIRTUAL TABLE v USING vec0(embedding FLOAT[4])");
const ins = db.prepare("INSERT INTO v(embedding) VALUES (?)");
ins.run(Buffer.from(new Float32Array([0.1, 0.2, 0.3, 0.4]).buffer));
ins.run(Buffer.from(new Float32Array([0.9, 0.8, 0.7, 0.6]).buffer));

const q = db.prepare(
  "SELECT rowid, distance FROM v WHERE embedding MATCH ? ORDER BY distance LIMIT 1",
);
const buf1 = Buffer.from(new Float32Array([0.1, 0.2, 0.3, 0.4]).buffer);
const buf2 = Buffer.from(new Float32Array([0.9, 0.8, 0.7, 0.6]).buffer);
console.log("nearest to A:", q.all(buf1));
console.log("nearest to B:", q.all(buf2));
console.log("sqlite-vec OK with implicit rowid");
db.close();
