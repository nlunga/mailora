import { useState } from 'react';
import type { Inline } from '@mailora/shared';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EditableText } from './EditableText';

describe('EditableText', () => {
  it('does not report an edit when focus comes and goes without changes', () => {
    const onChange = vi.fn();
    render(
      <EditableText
        mode="inline"
        label="Heading"
        value={[{ text: 'Hello ' }, { text: 'world', bold: true }]}
        onChange={onChange}
      />,
    );
    const box = screen.getByRole('textbox', { name: 'Heading' });
    fireEvent.focus(box);
    fireEvent.blur(box);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reads typed content back into the model', () => {
    const onChange = vi.fn();
    render(
      <EditableText mode="plain" label="Label" value="Buy" maxLength={10} onChange={onChange} />,
    );
    const box = screen.getByRole('textbox', { name: 'Label' });
    fireEvent.focus(box);
    box.textContent = 'Buy it now, today';
    fireEvent.input(box);
    expect(onChange).toHaveBeenLastCalledWith('Buy it now');
  });

  it('pastes plain text only and hands undo to the builder', () => {
    const onHistory = vi.fn();
    const exec = vi.fn();
    document.execCommand = exec;
    render(
      <EditableText
        mode="rich"
        label="Text"
        value={[]}
        onChange={() => {}}
        onHistory={onHistory}
      />,
    );
    const box = screen.getByRole('textbox', { name: 'Text' });
    fireEvent.focus(box);
    fireEvent.paste(box, {
      clipboardData: {
        getData: (t: string) => (t === 'text/plain' ? 'plain <b>x</b>' : '<b>rich</b>'),
      },
    });
    expect(exec).toHaveBeenCalledWith('insertText', false, 'plain <b>x</b>');
    fireEvent.keyDown(box, { key: 'z', ctrlKey: true });
    expect(onHistory).toHaveBeenCalledWith('undo');
    fireEvent.keyDown(box, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(onHistory).toHaveBeenLastCalledWith('redo');
  });

  it('renders text without editing when read-only', () => {
    render(
      <EditableText
        mode="plain"
        label="Label"
        value="Shop"
        maxLength={10}
        onChange={() => {}}
        readOnly
      />,
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Shop')).toBeInTheDocument();
  });

  it('survives coming back from the toolbar after the browser changed the text', () => {
    function Editor() {
      const [value, setValue] = useState<Inline[]>([{ text: 'Hello ' }, { text: 'world' }]);
      return <EditableText mode="inline" label="Heading" value={value} onChange={setValue} />;
    }
    render(<Editor />);
    const box = screen.getByRole('textbox', { name: 'Heading' });
    fireEvent.focus(box);
    box.innerHTML = '<b>Hello world</b>'; // what the browser's Bold does
    fireEvent.input(box);
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    const address = screen.getByLabelText('Link address');
    fireEvent.blur(box, { relatedTarget: address });
    fireEvent.focus(box); // the link is applied: focus returns
    expect(box.innerHTML).toBe('<b>Hello world</b>');
    fireEvent.blur(box);
    expect(screen.getByRole('textbox', { name: 'Heading' })).toHaveTextContent('Hello world');
  });
});
