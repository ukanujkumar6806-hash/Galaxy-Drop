import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findApp, findWindow, looksLikePlace, looksLikeSite, nickname } from '../src/main/apps.ts';
import { saysGoOn, saysNo, saysStop, saysYes } from '../src/main/words.ts';

test('short commands', () => {
  for (const s of ['Stop.', 'stop!', 'Top.', 'Cancel that', 'never mind', 'रुको']) assert.ok(saysStop(s), s);
  for (const s of ['Stop the music', 'go to the top', 'cancel my order', 'stop sharing my screen']) assert.ok(!saysStop(s), s);
  for (const s of ['Yes.', 'Go ahead', 'okay', 'Yeah, go ahead.']) assert.ok(saysYes(s), s);
  for (const s of ['yes but change the subject', 'not yet', 'send it to Alex instead']) assert.ok(!saysYes(s), s);
  assert.ok(saysNo("Don't."));
  assert.ok(saysNo('stop'));
  assert.ok(saysGoOn('Carry on.'));
});

const apps = ['Google Chrome', 'Word', 'WordPad', 'Microsoft Edge', 'Visual Studio Code', 'Visual Studio 2026', 'Uninstall Spotify', 'Spotify', 'Outlook (new)', 'Microsoft Teams', 'Paint 3D'].map((name) => ({ name, id: name }));
test('finds the app people mean', () => {
  for (const [said, name] of [['chrome', 'Google Chrome'], ['word', 'Word'], ['VS Code', 'Visual Studio Code'], ['spotify', 'Spotify'], ['Outlook', 'Outlook (new)'], ['edge', 'Microsoft Edge'], ['teams', 'Microsoft Teams'], ['Google Chrome', 'Google Chrome']]) {
    assert.equal(findApp(said!, apps)?.name, name, said);
  }
  assert.equal(findApp('photoshop', apps), null);
  assert.equal(nickname('File Explorer'), 'explorer.exe');
  assert.equal(nickname('Wi-Fi'), 'ms-settings:network-wifi');
});

test('prefers a window that is already open', () => {
  const windows = [{ hwnd: 1, title: 'notes about chrome', exe: 'notepad.exe' }, { hwnd: 2, title: 'Inbox - Google Chrome', exe: 'chrome.exe' }];
  assert.equal(findWindow('Chrome', windows)?.hwnd, 2);
  assert.equal(findWindow('Google Chrome', windows)?.hwnd, 2);
  assert.equal(findWindow('Word', windows), null);
});

test('tells sites and places from names', () => {
  for (const s of ['youtube.com', 'docs.google.com/x', 'bbc.co.uk']) assert.ok(looksLikeSite(s), s);
  for (const s of ['Word', 'notes.txt', 'setup.exe', 'https://a.com']) assert.ok(!looksLikeSite(s), s);
  assert.ok(looksLikePlace('ms-settings:display') && looksLikePlace('https://x.com') && !looksLikePlace('Paint'));
});
