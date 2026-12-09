import { assert, test } from 'orca/testing'
import { manifestVersion, releaseVersion } from './plugin-update'

test('reads the version from a plugin manifest and ignores anything else', () => {
  assert.equal(manifestVersion('{"id":"global-instructions","version":"0.2.0"}'), '0.2.0')
  assert.equal(manifestVersion('{"id":"global-instructions"}'), undefined)
  assert.equal(manifestVersion('{"version":2}'), undefined)
  assert.equal(manifestVersion('[]'), undefined)
  assert.equal(manifestVersion('<html>Not Found</html>'), undefined)
  assert.equal(manifestVersion(''), undefined)
})

test('reads the tag from a GitHub release and ignores a missing release', () => {
  assert.equal(releaseVersion('{"tag_name":"v0.2.0","name":"0.2.0"}'), 'v0.2.0')
  assert.equal(releaseVersion('{"message":"Not Found","status":"404"}'), undefined)
  assert.equal(releaseVersion(''), undefined)
})
