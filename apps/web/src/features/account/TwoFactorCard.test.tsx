import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@mailora/shared';
import { renderRoutes, routeFetch } from '../../test-utils';
import { meAs } from '../contacts/fixtures.test-helpers';
import { TwoFactorCard } from './TwoFactorCard';

afterEach(() => vi.unstubAllGlobals());

const CODES = Array.from({ length: 10 }, (_, i) => `AAAA${i}-BBBBB`);
const wrongCode = {
  status: 400,
  body: {
    error: {
      code: 'VALIDATION_FAILED',
      message: 'That code is not right.',
      fieldErrors: { code: ['That code is not right.'] },
    },
  },
};

function open(enabled: boolean) {
  const base = meAs('read_only');
  let current: MeResponse = { ...base, user: { ...base.user, mfaEnabled: enabled } };
  const sent: Array<{ route: string; body: unknown }> = [];
  routeFetch({
    'GET /api/auth/me': () => ({ status: 200, body: current }),
    'GET /api/account/mfa': () => ({
      status: 200,
      body: { enabled: current.user.mfaEnabled, recoveryCodesLeft: 2 },
    }),
    'POST /api/account/mfa/setup': (body) => {
      sent.push({ route: 'setup', body });
      return {
        status: 200,
        body: {
          secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
          uri: 'otpauth://totp/Mailora:x?secret=J',
          qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>',
        },
      };
    },
    'POST /api/account/mfa/enable': (body) => {
      sent.push({ route: 'enable', body });
      if ((body as { code: string }).code !== '123456') return wrongCode;
      current = { ...current, user: { ...current.user, mfaEnabled: true } };
      return { status: 200, body: { recoveryCodes: CODES } };
    },
    'POST /api/account/mfa/disable': (body) => {
      sent.push({ route: 'disable', body });
      current = { ...current, user: { ...current.user, mfaEnabled: false } };
      return { status: 204 };
    },
    'POST /api/account/mfa/recovery-codes': (body) => {
      sent.push({ route: 'codes', body });
      return { status: 200, body: { recoveryCodes: CODES } };
    },
  });
  renderRoutes([{ path: '/', element: <TwoFactorCard /> }], '/', (c) =>
    c.setQueryData(['me'], current),
  );
  return { sent };
}

describe('TwoFactorCard', () => {
  it('sets up with the password and a code, then shows the recovery codes once', async () => {
    const { sent } = open(false);
    expect(screen.getByText('Two-factor sign-in is off.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set up two-factor sign-in' }));
    // The QR code is an image of the server's SVG, never inserted as markup (AUD-399).
    const qr = await screen.findByRole('img', { name: 'QR code for your authenticator app' });
    expect(qr.getAttribute('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
    expect(document.querySelector('svg rect')).toBeNull();
    // The password is not carried into the code box, which shows what it holds.
    expect(screen.getByLabelText('Code from the app')).toHaveValue('');
    expect(await screen.findByTestId('mfa-secret')).toHaveTextContent(
      'JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP',
    );
    expect(screen.getByRole('link', { name: /Open it in your authenticator app/ })).toHaveAttribute(
      'href',
      'otpauth://totp/Mailora:x?secret=J',
    );
    fireEvent.change(screen.getByLabelText('Code from the app'), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(
      await screen.findByText('That code is not right.', { selector: 'p' }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Code from the app'), { target: { value: ' 123456 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    const list = await screen.findByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(sent.map((s) => s.route)).toEqual(['setup', 'enable', 'enable']);
    expect(sent[2]!.body).toEqual({ code: '123456' });
    fireEvent.click(screen.getByRole('button', { name: 'I have saved them' }));
    expect(await screen.findByText(/Two-factor sign-in is on/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Recovery codes' })).not.toBeInTheDocument();
  });

  it('when on: warns when few codes are left, makes new codes, and turns off', async () => {
    const { sent } = open(true);
    expect(await screen.findByText(/You have 2 unused recovery codes/)).toBeInTheDocument();
    expect(screen.getByText(/running out of recovery codes/)).toBeInTheDocument();
    const [codesField] = screen.getAllByLabelText('Code from the app');
    fireEvent.change(codesField!, { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make new recovery codes' }));
    expect(await screen.findByRole('list', { name: 'Recovery codes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'I have saved them' }));

    fireEvent.change(await screen.findByLabelText('Current password'), { target: { value: 'pw' } });
    fireEvent.change(screen.getByLabelText('Code from the app or a recovery code'), {
      target: { value: 'AAAA0-BBBBB' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Turn off two-factor sign-in' }));
    expect(await screen.findByText('Two-factor sign-in is off.')).toBeInTheDocument();
    expect(sent.at(-1)).toEqual({
      route: 'disable',
      body: { currentPassword: 'pw', code: 'AAAA0-BBBBB' },
    });
  });
});
