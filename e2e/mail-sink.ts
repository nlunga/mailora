/**
 * SMTP sink for end-to-end tests: accepts every message on SMTP_PORT and
 * serves them as JSON on HTTP_PORT (GET /messages?to=<address>). Bound to
 * 127.0.0.1 only. Never relays anything.
 */
import { createServer } from 'node:http';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const SMTP_PORT = Number(process.env.SINK_SMTP_PORT ?? 1126);
const HTTP_PORT = Number(process.env.SINK_HTTP_PORT ?? 8126);

interface Message {
  to: string;
  subject: string;
  text: string;
  receivedAt: string;
}
const messages: Message[] = [];

const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ['STARTTLS', 'AUTH'],
  logger: false,
  onData(stream, _session, callback) {
    simpleParser(stream)
      .then((mail) => {
        const to = Array.isArray(mail.to) ? mail.to[0] : mail.to;
        messages.push({
          to: to?.value[0]?.address ?? '',
          subject: mail.subject ?? '',
          text: mail.text ?? '',
          receivedAt: new Date().toISOString(),
        });
        callback();
      })
      .catch(callback);
  },
});
smtp.listen(SMTP_PORT, '127.0.0.1');

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200).end('ok');
    return;
  }
  if (url.pathname === '/messages') {
    const to = url.searchParams.get('to');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(to ? messages.filter((m) => m.to === to) : messages));
    return;
  }
  res.writeHead(404).end();
}).listen(HTTP_PORT, '127.0.0.1');
