import { describe, expect, it } from 'vitest';
import { placeBar } from './FloatingBar';

const rect = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  right: left + width,
  bottom: top + height,
});
const canvas = rect(0, 100, 1000, 600);
const bar = { width: 500, height: 40 };

describe('placeBar', () => {
  it('puts the bar above its block', () => {
    expect(placeBar(rect(200, 300, 600, 50), canvas, bar, 'left')).toEqual({ x: 0, y: -46 });
    expect(placeBar(rect(200, 300, 600, 50), canvas, bar, 'right')).toEqual({ x: 100, y: -46 });
  });

  it('goes below a block with no room above it', () => {
    expect(placeBar(rect(200, 120, 600, 50), canvas, bar, 'left').y).toBe(56);
  });

  it('stays at the top of the canvas over a block taller than the canvas', () => {
    expect(placeBar(rect(200, 0, 600, 900), canvas, bar, 'left').y).toBe(106);
  });

  it('never passes the sides of the canvas', () => {
    expect(placeBar(rect(700, 300, 200, 50), canvas, bar, 'left').x).toBe(-206);
    expect(placeBar(rect(20, 300, 200, 50), canvas, bar, 'right').x).toBe(-14);
  });
});
