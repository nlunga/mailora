import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ColourInput } from './fields';

describe('ColourInput', () => {
  it('shows an unset colour as no colour, not black', () => {
    render(
      <ColourInput
        label="Background"
        value={undefined}
        onChange={() => {}}
        optional
        placeholder="Content background"
      />,
    );
    expect(screen.getByTestId('colour-unset')).toBeInTheDocument();
    expect(screen.getByLabelText('Background picker')).toHaveValue('#ffffff');
    expect(screen.getByPlaceholderText('Content background')).toHaveValue('');
  });

  it('shows the chosen colour once one is set', () => {
    const onChange = vi.fn();
    render(<ColourInput label="Background" value={undefined} onChange={onChange} optional />);
    fireEvent.change(screen.getByLabelText('Background'), { target: { value: '#1a2b3c' } });
    expect(onChange).toHaveBeenCalledWith('#1a2b3c');
    expect(screen.queryByTestId('colour-unset')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Background picker')).toHaveValue('#1a2b3c');
  });
});
