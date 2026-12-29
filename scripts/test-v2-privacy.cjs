const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { setDatabase } = require('../.contract-test-dist/src/main/storage/connection')
const privacy = require('../.contract-test-dist/src/main/privacy/projectPrivacy')

async function run() {
  const db = new DatabaseSync(':memory:')
  setDatabase(db)
  db.exec(`CREATE TABLE app_state(key PRIMARY KEY,value_json,updated_at,record_version DEFAULT 1);
    CREATE TABLE metadata(key,value);
    INSERT INTO metadata VALUES ('sync_protocol','2');
    CREATE TABLE v2_inbox(reason,due);
    CREATE TABLE v2_fields(kind,entity,field,op);
    CREATE TABLE v2_local_policy(singleton PRIMARY KEY,id,base,policy,changed);`)
  const answers = ['first_pet','memorable_city'].map(questionId => ({questionId, answer:'fixture-' + questionId}))
  const policy = () => db.prepare('SELECT policy FROM v2_local_policy').get().policy
  await privacy.setupProjectPrivacy('fixture-one', answers)
  const first = policy()
  privacy.acceptKernelPrivacy(true)
  await privacy.changeProjectPrivacyPassword('fixture-one','fixture-two')
  const second = policy()
  assert.notEqual(first, second)
  await assert.rejects(privacy.recoverProjectPrivacy(answers.map(a => ({...a,answer:'wrong'})), 'fixture-three'))
  assert.equal(policy(), second)
  await privacy.recoverProjectPrivacy(answers, 'fixture-three')
  const third = policy()
  assert.notEqual(second, third)
  assert.doesNotMatch(third, /fixture|answer|question|recovery/i)
  db.exec("INSERT INTO v2_inbox VALUES ('privacy',-1)")
  await assert.rejects(privacy.recoverProjectPrivacy(answers,'fixture-four'), /PRIVACY_LOCKED/)
  assert.equal(policy(), third)
  db.close()
  console.log('V2 privacy OK')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
