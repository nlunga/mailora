import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useUrlToken } from './use-url-token';

function Probe() {
  return <p>token={useUrlToken() ?? 'none'}</p>;
}

afterEach(() => window.history.replaceState(null, '', '/'));

describe('useUrlToken', () => {
  it('returns the token and removes it from the address bar', () => {
    window.history.replaceState(null, '', '/verify-email?token=abc123&keep=1#x');
    render(<Probe />);
    expect(screen.getByText('token=abc123')).toBeInTheDocument();
    expect(window.location.search).toBe('?keep=1');
    expect(window.location.hash).toBe('#x');
  });

  it('returns null without a token', () => {
    window.history.replaceState(null, '', '/verify-email');
    render(<Probe />);
    expect(screen.getByText('token=none')).toBeInTheDocument();
  });
});
