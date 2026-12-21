import assert from 'node:assert/strict';
import test from 'node:test';

import {
  formatRemoteProjectLabel,
  formatRemoteProjectPath,
  getRemoteProjectBaseName,
  isRemoteProjectPath,
  isValidSshHostId,
  normalizeRemoteDirectoryPath,
  parseRemoteProjectPath,
} from '@/modules/remote-hosts/project-location.js';

test('parses an ssh project path into its host and absolute directory', () => {
  assert.deepEqual(
    parseRemoteProjectPath('ssh://host-1/var/www/app'),
    { hostId: 'host-1', remotePath: '/var/www/app' },
  );
});

test('normalizes dot segments and duplicate separators before use', () => {
  assert.deepEqual(
    parseRemoteProjectPath('ssh://host-1//var//www/./app/'),
    { hostId: 'host-1', remotePath: '/var/www/app' },
  );
  assert.equal(normalizeRemoteDirectoryPath('/a/b/../c'), '/a/c');
});

test('rejects relative, root, traversal and malformed remote paths', () => {
  assert.equal(parseRemoteProjectPath('ssh://host-1/'), null);
  assert.equal(parseRemoteProjectPath('ssh://host-1/var/../..'), null);
  assert.equal(parseRemoteProjectPath('ssh:///var/www'), null);
  assert.equal(parseRemoteProjectPath('ssh://ho\u0001st/var'), null);
  assert.equal(parseRemoteProjectPath('ssh://host-1\\var'), null);
  assert.equal(parseRemoteProjectPath('http://host-1/var/www'), null);
});

test('dot segments clamp inside the absolute root rather than escaping it', () => {
  assert.deepEqual(
    parseRemoteProjectPath('ssh://host-1/../etc'),
    { hostId: 'host-1', remotePath: '/etc' },
  );
  assert.deepEqual(
    parseRemoteProjectPath('ssh://host-1/srv/app/../../etc'),
    { hostId: 'host-1', remotePath: '/etc' },
  );
});

test('remote path parsing is limited to the ssh scheme', () => {
  assert.equal(isRemoteProjectPath('SSH://host-1/var/www'), true);
  assert.equal(isRemoteProjectPath('ssh://host-1/var/www'), true);
  assert.equal(isRemoteProjectPath('/home/user/project'), false);
  assert.equal(isRemoteProjectPath(null), false);
});

test('host ids accept the characters the transport can address', () => {
  assert.equal(isValidSshHostId('670e4f86-ebd2-4c20-aa6c-33e6474d7664'), true);
  assert.equal(isValidSshHostId('host_1.example'), true);
  assert.equal(isValidSshHostId('host/1'), false);
  assert.equal(isValidSshHostId(''), false);
  assert.equal(isValidSshHostId('x'.repeat(129)), false);
});

test('formats a canonical project key and reads its display parts', () => {
  assert.equal(
    formatRemoteProjectPath('host-1', '/srv/app/'),
    'ssh://host-1/srv/app',
  );
  assert.equal(getRemoteProjectBaseName('ssh://host-1/srv/app'), 'app');
  assert.equal(
    formatRemoteProjectLabel('ssh://host-1/srv/app', 'production'),
    'production:/srv/app',
  );
});

test('formatting rejects a path that is not an absolute directory', () => {
  assert.throws(() => formatRemoteProjectPath('host-1', 'relative/path'));
  assert.throws(() => formatRemoteProjectPath('host-1', '/'));
  assert.throws(() => formatRemoteProjectPath('bad/host', '/srv/app'));
});
