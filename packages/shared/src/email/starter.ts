import type { Box, EmailDocument } from './document.js';
import { EMAIL_DOCUMENT_VERSION } from './document.js';

export const box = (top: number, right = top, bottom = top, left = right): Box => ({
  top,
  right,
  bottom,
  left,
});

/**
 * A complete, valid starting design: logo, headline, text, button and a
 * footer with the required unsubscribe link. Used for new emails and as a
 * rendering fixture.
 */
export function starterDocument(): EmailDocument {
  return {
    version: EMAIL_DOCUMENT_VERSION,
    settings: {
      width: 600,
      backgroundColor: '#f4f5f7',
      contentBackgroundColor: '#ffffff',
      fontFamily: 'arial',
      fontSize: 16,
      lineHeight: 1.5,
      textColor: '#1f2933',
      linkColor: '#3b5bdb',
      preheader: '',
    },
    rows: [
      {
        id: 'row-header',
        columns: [
          {
            id: 'col-header',
            padding: box(0),
            verticalAlign: 'top',
            blocks: [
              {
                id: 'heading-1',
                type: 'heading',
                level: 1,
                text: [{ text: 'Hello {{contact.first_name|there}}' }],
                align: 'left',
                padding: box(10, 25),
              },
              {
                id: 'text-1',
                type: 'text',
                content: [{ type: 'paragraph', children: [{ text: 'Write your message here.' }] }],
                align: 'left',
                padding: box(10, 25),
              },
              {
                id: 'button-1',
                type: 'button',
                label: 'Read more',
                href: '',
                align: 'left',
                backgroundColor: '#3b5bdb',
                textColor: '#ffffff',
                borderRadius: 4,
                fontSize: 16,
                fontWeight: 600,
                paddingX: 24,
                paddingY: 12,
                fullWidth: false,
                padding: box(10, 25),
              },
            ],
          },
        ],
        fullWidth: false,
        padding: box(20, 0),
        stackOnMobile: true,
        visibility: 'all',
      },
      {
        id: 'row-footer',
        columns: [
          {
            id: 'col-footer',
            padding: box(0),
            verticalAlign: 'top',
            blocks: [
              {
                id: 'footer-text',
                type: 'text',
                content: [
                  {
                    type: 'paragraph',
                    children: [
                      { text: 'You are receiving this email from {{organisation.name}}. ' },
                      { text: 'Unsubscribe', href: '{{unsubscribe_url}}' },
                    ],
                  },
                ],
                align: 'center',
                color: '#616e7c',
                fontSize: 12,
                padding: box(10, 25),
              },
            ],
          },
        ],
        fullWidth: false,
        padding: box(10, 0),
        stackOnMobile: true,
        visibility: 'all',
      },
    ],
  };
}
