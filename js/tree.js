// ═══════════════════════════════════════════
// RESULT TREE
// ═══════════════════════════════════════════

import { MATE_VAL, REFUTATION_TIME_LIMIT, MIN_REF_DEPTH } from './constants.js';
import { opp, movesEqual } from './geometry.js';
import { isInCheck, generateLegalMoves, terminalState } from './rules.js';
import { deepCopyBoard, applyBoardCopy } from './board.js';
import { moveToNotation } from './notation.js';
import { findRefutation } from './search.js';

// Legal moves for `side`, restricted to check-giving moves when the
// 連將殺 (continuous-check) mode is on and the side to move is red.
export function generateForcedMoves(b, side, continuousCheck = false) {
  const moves = generateLegalMoves(b, side);
  if (!continuousCheck || side !== 'red') return moves;
  return moves.filter(m => isInCheck(applyBoardCopy(b, m), 'black'));
}

const evalOn = terminalState;

// Number of plies in the longest displayed line below `node`.
export function variationHeight(node) {
  const children = node.children ?? [];
  if (children.length === 0) return 0;
  let max = 0;
  for (const child of children) max = Math.max(max, variationHeight(child));
  return max + 1;
}

// A black node flagged mate/stalemate means red is mated/stalemated, so black
// does not lose on that line: treat it as surviving forever.
function survivalLength(node) {
  return node.isMate || node.isStalemate ? Infinity : variationHeight(node);
}

// Sort black replies so the lines where black survives longest come first.
// Only groups made up entirely of black moves are reordered, keeping red's
// choices and black-winning trees in their original order. Ties keep the
// original (move-generation) order.
export function sortBlackReplies(node) {
  const children = node.children ?? [];
  for (const child of children) sortBlackReplies(child);
  if (children.length > 1 && children.every(child => child.color === 'black')) {
    children.sort((a, b) => {
      const diff = survivalLength(b) - survivalLength(a);
      return Number.isNaN(diff) ? 0 : diff;
    });
  }
  return node;
}

// Refute `mover`'s continuations from position `pos` (turn = `mover`) by
// searching with `searchColor`. Returns the refutation children of the
// mover's node, or [] when no refutation was found. Kept in sync between
// app.js (main-line branch) and pvToTree (variant expansion).
export async function buildRefutationBranch(pos, mover, searchColor, cfg) {
  const context = cfg.context;
  if (context && (context.isCancelled() || Date.now() >= context.deadline)) return [];
  const start = Date.now();
  const ref = await findRefutation(pos, searchColor, cfg.refDepth, start,
    Math.min(REFUTATION_TIME_LIMIT, Math.max(1, (context?.deadline ?? (start + REFUTATION_TIME_LIMIT)) - start)), context);
  if (!ref || ref.interrupted || !ref.move) return [];

  const refBoard = applyBoardCopy(pos, ref.move);
  const refNode = {
    move: ref.move, notation: moveToNotation(pos, ref.move, searchColor),
    color: searchColor,
    ...evalOn(refBoard, mover),
    children: [], board: deepCopyBoard(refBoard),
  };

  if (Math.abs(ref.score) > MATE_VAL / 2) {
    const followMoves = generateForcedMoves(refBoard, mover, context?.continuousCheck);
    const followups = [];
    for (const rr of followMoves) {
      if (context && (context.isCancelled() || Date.now() >= context.deadline)) break;
      const rrBoard = applyBoardCopy(refBoard, rr);
      const rrState = evalOn(rrBoard, searchColor);
      const ref2Start = Date.now();
      const ref2 = await findRefutation(rrBoard, searchColor, cfg.refDepth2, ref2Start,
        Math.min(REFUTATION_TIME_LIMIT, Math.max(1, (context?.deadline ?? (ref2Start + REFUTATION_TIME_LIMIT)) - ref2Start)), context);
      const children2 = [];
      if (ref2 && !ref2.interrupted && ref2.move && Math.abs(ref2.score) > MATE_VAL / 2) {
        const ref2Board = applyBoardCopy(rrBoard, ref2.move);
        const ref2State = evalOn(ref2Board, mover);
        const ref2Children = [];
        if (ref2.pv && ref2.pv.length > 1) {
          const oppMove = ref2.pv[1];
          const oppBoard = applyBoardCopy(ref2Board, oppMove);
          const oppState = evalOn(oppBoard, searchColor);
          const ref2Sub = ref2.pv.length > 2
            ? await pvToTree(oppBoard, ref2.pv.slice(2), searchColor, cfg.pvStartDepth, cfg.pvMaxDepth, context)
            : null;
          ref2Children.push({
            move: oppMove, notation: moveToNotation(ref2Board, oppMove, mover),
            color: mover,
            isMate: oppState.isMate, isStalemate: oppState.isStalemate,
            children: ref2Sub ? [ref2Sub] : [],
            board: deepCopyBoard(oppBoard),
          });
        }
        children2.push({
          move: ref2.move, notation: moveToNotation(rrBoard, ref2.move, searchColor),
          color: searchColor,
          isMate: ref2State.isMate, isStalemate: ref2State.isStalemate,
          children: ref2Children,
          board: deepCopyBoard(ref2Board),
        });
      }
      followups.push({
        move: rr, notation: moveToNotation(refBoard, rr, mover),
        color: mover,
        isMate: rrState.isMate, isStalemate: rrState.isStalemate,
        children: children2,
        board: deepCopyBoard(rrBoard),
      });
    }
    refNode.children = followups;
  } else if (cfg.flatOnNonMate) {
    const flatMoves = generateForcedMoves(refBoard, mover, context?.continuousCheck);
    refNode.children = flatMoves.slice(0, 1).map(rr => {
      const nb = applyBoardCopy(refBoard, rr);
      const st = evalOn(nb, opp(mover));
      return {
        move: rr, notation: moveToNotation(refBoard, rr, mover),
        color: mover,
        isMate: st.isMate, isStalemate: st.isStalemate,
        children: [], board: deepCopyBoard(nb),
      };
    });
  }
  return [refNode];
}

export async function pvToTree(b, pv, color, depth, maxDepth, context) {
  if ((context && (context.isCancelled() || Date.now() >= context.deadline)) || !pv || pv.length === 0 || depth > maxDepth) return null;

  const m = pv[0];
  const rest = pv.slice(1);
  const nb = applyBoardCopy(b, m);
  const end = evalOn(nb, opp(color));

  const node = {
    move: m, notation: moveToNotation(b, m, color),
    color: color, isMate: end.isMate, isStalemate: end.isStalemate, children: [],
    board: deepCopyBoard(nb)
  };

  const nextColor = opp(color);
  const responses = generateForcedMoves(nb, nextColor, context?.continuousCheck);

  for (const resp of responses) {
    if (context && (context.isCancelled() || Date.now() >= context.deadline)) break;
    const respBoard = applyBoardCopy(nb, resp);
    const isPV = rest.length > 0 && movesEqual(resp, rest[0]);
    const respState = evalOn(respBoard, color);
    let childNode;

    if (isPV) {
      const sub = await pvToTree(respBoard, rest.slice(1), color, depth + 1, maxDepth, context);
      childNode = {
        move: resp, notation: moveToNotation(nb, resp, nextColor),
        color: nextColor,
        isMate: respState.isMate, isStalemate: respState.isStalemate,
        children: sub ? [sub] : [],
        board: deepCopyBoard(respBoard),
      };
    } else if (respState.isMate || respState.isStalemate) {
      childNode = {
        move: resp, notation: moveToNotation(nb, resp, nextColor),
        color: nextColor,
        isMate: respState.isMate, isStalemate: respState.isStalemate,
        children: [], board: deepCopyBoard(respBoard),
      };
    } else {
      const cfg = {
        refDepth: Math.max(MIN_REF_DEPTH, maxDepth - depth - 1),
        refDepth2: Math.max(MIN_REF_DEPTH, maxDepth - depth - 2),
        pvStartDepth: depth + 3, pvMaxDepth: maxDepth,
        flatOnNonMate: true,
      };
        const refChildren = await buildRefutationBranch(respBoard, nextColor, color, { ...cfg, context });
      if (refChildren.length === 0) continue;
      childNode = {
        move: resp, notation: moveToNotation(nb, resp, nextColor),
        color: nextColor,
        isMate: respState.isMate, isStalemate: respState.isStalemate,
        children: refChildren,
        board: deepCopyBoard(respBoard),
      };
    }
    node.children.push(childNode);
  }
  return node;
}
