import { test } from 'node:test';
import assert from 'node:assert/strict';
import { variationHeight, sortBlackReplies } from '../js/tree.js';

const node = (color, children = [], extra = {}) => ({ color, children, ...extra });

// A simple chain with `plies` edges, so its variation height equals `plies`.
function line(plies, color, id) {
  let current = node(color, [], { id: `${id}:leaf` });
  for (let i = plies; i >= 1; i--) {
    current = node(color, [current], { id: i === 1 ? id : `${id}:${i}` });
  }
  return current;
}

test('variationHeight counts the longest displayed line', () => {
  assert.equal(variationHeight(node('black')), 0);
  assert.equal(variationHeight(line(1, 'black', 'one')), 1);
  assert.equal(variationHeight(node('red', [line(1, 'black', 'a'), line(3, 'black', 'b')])), 4);
});

test('sortBlackReplies puts the longest black survival first', () => {
  const root = node('red', [
    line(2, 'black', 'short'),
    line(4, 'black', 'long-a'),
    line(4, 'black', 'long-b'),
  ]);
  sortBlackReplies(root);
  assert.deepEqual(root.children.map(child => child.id), ['long-a', 'long-b', 'short']);
  assert.deepEqual(root.children.map(variationHeight), [4, 4, 2]);
});

test('sortBlackReplies sorts black reply groups at every depth', () => {
  const deepRed = node('red', [
    line(1, 'black', 'shallow'),
    line(3, 'black', 'deep'),
  ]);
  const root = node('red', [node('black', [deepRed], { id: 'reply' })]);
  sortBlackReplies(root);
  assert.deepEqual(deepRed.children.map(child => child.id), ['deep', 'shallow']);
});

test('sortBlackReplies leaves red reply groups alone', () => {
  const root = node('black', [
    line(1, 'red', 'r1'),
    line(3, 'red', 'r3'),
  ]);
  sortBlackReplies(root);
  assert.deepEqual(root.children.map(child => child.id), ['r1', 'r3']);
});

test('sortBlackReplies ranks non-losing black replies first', () => {
  const longButLost = line(5, 'black', 'long-but-lost');
  const redMated = node('black', [], { id: 'red-mated', isMate: true });
  const redStalemated = node('black', [], { id: 'red-stalemated', isStalemate: true });
  const root = node('red', [longButLost, redMated, redStalemated]);
  sortBlackReplies(root);
  assert.deepEqual(root.children.map(child => child.id), ['red-mated', 'red-stalemated', 'long-but-lost']);
});
