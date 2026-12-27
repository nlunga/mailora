import { createContext, useContext, type Dispatch } from 'react';
import type { EmailIssue } from '@mailora/shared';
import type { DragPayload, DropTarget } from './drop';
import type { BuilderAction, BuilderState } from './model';

export type Device = 'desktop' | 'tablet' | 'mobile';

export const DEVICE_WIDTHS: Record<Device, number> = { desktop: 0, tablet: 768, mobile: 375 };

export interface BuilderContextValue {
  state: BuilderState;
  dispatch: Dispatch<BuilderAction>;
  readOnly: boolean;
  device: Device;
  /** What is being dragged (dataTransfer cannot be read during dragover). */
  getDrag: () => DragPayload | null;
  setDrag: (payload: DragPayload | null) => void;
  dropTarget: DropTarget | null;
  setDropTarget: (t: DropTarget | null) => void;
  /** Lint issues by block, column or row id. */
  issuesById: Map<string, EmailIssue[]>;
  mergeTags: string[];
  /** An RSS campaign's email: the RSS posts block is offered (ADR-0029). */
  allowRss: boolean;
}

export const BuilderContext = createContext<BuilderContextValue | null>(null);

/**
 * The parts of the builder that do not change while editing. Canvas rows and
 * blocks read only this context, so a memoised row re-renders only when its
 * own props change (the edited row, the selection, the drop target).
 */
export type StableBuilder = Pick<
  BuilderContextValue,
  'dispatch' | 'readOnly' | 'getDrag' | 'setDrag' | 'setDropTarget' | 'mergeTags'
>;

export const StableContext = createContext<StableBuilder | null>(null);

export function useStable(): StableBuilder {
  const ctx = useContext(StableContext);
  if (!ctx) throw new Error('useStable outside the builder');
  return ctx;
}

export function useBuilder(): BuilderContextValue {
  const ctx = useContext(BuilderContext);
  if (!ctx) throw new Error('useBuilder outside the builder');
  return ctx;
}

/** Keyboard focus is in a field or inline editor, where shortcuts must not fire. */
export function isEditingText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT'
  );
}
