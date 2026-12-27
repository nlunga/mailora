/**
 * A small, non-interactive picture of a design: the builder canvas itself,
 * read-only, scaled down and inert. It needs no server render (or headless
 * browser), so template galleries stay cheap on a small server.
 */
import { useMemo } from 'react';
import type { EmailDocument } from '@mailora/shared';
import { Canvas } from './Canvas';
import {
  BuilderContext,
  StableContext,
  type BuilderContextValue,
  type StableBuilder,
} from './context';
import { initialState } from './model';

/** The canvas's width at full size: content width plus its padding. */
const FULL_WIDTH = 680;
const noop = () => {};

export default function DesignThumbnail({
  doc,
  width = 260,
  height = 300,
}: {
  doc: EmailDocument;
  width?: number;
  height?: number;
}) {
  const scale = width / FULL_WIDTH;
  const stable = useMemo<StableBuilder>(
    () => ({
      dispatch: noop,
      readOnly: true,
      getDrag: () => null,
      setDrag: noop,
      setDropTarget: noop,
      mergeTags: [],
    }),
    [],
  );
  const ctx = useMemo<BuilderContextValue>(
    () => ({
      ...stable,
      state: initialState(doc),
      device: 'desktop',
      dropTarget: null,
      issuesById: new Map(),
      allowRss: false,
    }),
    [stable, doc],
  );
  return (
    <div
      aria-hidden="true"
      inert
      className="pointer-events-none overflow-hidden select-none"
      style={{ width, height, backgroundColor: doc.settings.backgroundColor }}
    >
      <div style={{ width: FULL_WIDTH, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
        <BuilderContext.Provider value={ctx}>
          <StableContext.Provider value={stable}>
            <Canvas />
          </StableContext.Provider>
        </BuilderContext.Provider>
      </div>
    </div>
  );
}
