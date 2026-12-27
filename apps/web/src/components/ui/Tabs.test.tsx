import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { useMenuKeyboard } from '../../lib/use-menu-keyboard';
import { TabList, tabPanelProps } from './Tabs';

function Tabs() {
  const [tab, setTab] = useState<'a' | 'b' | 'c'>('a');
  return (
    <>
      <TabList
        id="t"
        label="Letters"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
          { value: 'c', label: 'C' },
        ]}
        tabClassName={() => ''}
      />
      <div {...tabPanelProps('t', tab)}>Panel {tab}</div>
    </>
  );
}

describe('TabList (AUD-134)', () => {
  it('keeps one tab in the tab order and moves with arrows, Home and End', () => {
    render(<Tabs />);
    const tab = (name: string) => screen.getByRole('tab', { name });
    expect(tab('A')).toHaveAttribute('tabindex', '0');
    expect(tab('B')).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel', { name: 'A' })).toHaveTextContent('Panel a');

    tab('A').focus();
    fireEvent.keyDown(tab('A'), { key: 'ArrowRight' });
    expect(tab('B')).toHaveFocus();
    expect(tab('B')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'B' })).toHaveTextContent('Panel b');
    fireEvent.keyDown(tab('B'), { key: 'End' });
    expect(tab('C')).toHaveFocus();
    fireEvent.keyDown(tab('C'), { key: 'ArrowRight' });
    expect(tab('A')).toHaveFocus();
    fireEvent.keyDown(tab('A'), { key: 'ArrowLeft' });
    expect(tab('C')).toHaveFocus();
    fireEvent.keyDown(tab('C'), { key: 'Home' });
    expect(tab('A')).toHaveAttribute('aria-selected', 'true');
    expect(tab('A')).toHaveAttribute('aria-controls', 't-panel-a');
  });
});

function Menu() {
  const [open, setOpen] = useState(false);
  const { triggerRef, menuRef, onKeyDown } = useMenuKeyboard(open, () => setOpen(false));
  return (
    <>
      <button ref={triggerRef} aria-haspopup="menu" onClick={() => setOpen(!open)}>
        Actions
      </button>
      {open && (
        <div ref={menuRef} role="menu" onKeyDown={onKeyDown}>
          <button role="menuitem">One</button>
          <button role="menuitem" disabled>
            Off
          </button>
          <button role="menuitem">Two</button>
        </div>
      )}
    </>
  );
}

describe('useMenuKeyboard (AUD-134)', () => {
  it('focuses the first item, skips disabled ones, wraps, and Escape returns to the button', () => {
    render(<Menu />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions' }));
    const item = (name: string) => screen.getByRole('menuitem', { name });
    expect(item('One')).toHaveFocus();
    fireEvent.keyDown(item('One'), { key: 'ArrowDown' });
    expect(item('Two')).toHaveFocus();
    fireEvent.keyDown(item('Two'), { key: 'ArrowDown' });
    expect(item('One')).toHaveFocus();
    fireEvent.keyDown(item('One'), { key: 'ArrowUp' });
    expect(item('Two')).toHaveFocus();
    fireEvent.keyDown(item('Two'), { key: 'Home' });
    expect(item('One')).toHaveFocus();
    fireEvent.keyDown(item('One'), { key: 'End' });
    expect(item('Two')).toHaveFocus();
    fireEvent.keyDown(item('Two'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions' })).toHaveFocus();
  });

  it('closes on Tab, with items out of the tab order so focus moves past the menu', () => {
    render(<Menu />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions' }));
    for (const item of screen.getAllByRole('menuitem')) {
      expect(item).toHaveAttribute('tabindex', '-1');
    }
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'One' }), { key: 'Tab' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
