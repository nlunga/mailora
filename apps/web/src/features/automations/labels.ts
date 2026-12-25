import {
  NODE_LABELS,
  type AutomationEmail,
  type AutomationNode,
  type AutomationTrigger,
  type CustomFieldSummary,
  type TagSummary,
  type AudienceSummary,
} from '@mailora/shared';

export interface Lookups {
  audiences: AudienceSummary[];
  tags: TagSummary[];
  fields: CustomFieldSummary[];
  campaigns: Array<{ id: string; name: string }>;
  forms: Array<{ id: string; name: string }>;
  emails: AutomationEmail[];
}

export const EMPTY_LOOKUPS: Lookups = {
  audiences: [],
  tags: [],
  fields: [],
  campaigns: [],
  forms: [],
  emails: [],
};

const nameOf = <T extends { id: string; name: string }>(list: T[], id: string, missing: string) =>
  list.find((x) => x.id === id)?.name ?? missing;

export function fieldLabel(field: string, fields: CustomFieldSummary[]): string {
  if (field === 'first_name') return 'First name';
  if (field === 'last_name') return 'Last name';
  return fields.find((f) => f.id === field)?.label ?? 'a field';
}

const plural = (n: number, unit: string) => `${n} ${n === 1 ? unit : `${unit}s`}`;

/** One line saying what starts the automation. */
export function describeTrigger(t: AutomationTrigger, l: Lookups): string {
  switch (t.type) {
    case 'subscribed':
      return t.includeImports
        ? 'When someone subscribes to the audience, including imports'
        : 'When someone subscribes to the audience';
    case 'tag_added':
      return `When a contact gets the tag “${nameOf(l.tags, t.tagId, 'a tag')}”`;
    case 'field_updated':
      return `When a contact’s ${fieldLabel(t.field, l.fields)} changes`;
    case 'date': {
      const field = fieldLabel(t.fieldId, l.fields);
      const when =
        t.offsetDays === 0
          ? 'On'
          : t.offsetDays < 0
            ? `${plural(-t.offsetDays, 'day')} before`
            : `${plural(t.offsetDays, 'day')} after`;
      return `${when} each contact’s ${field}${t.yearly ? ', every year' : ''}`;
    }
    case 'campaign_activity':
      return `When a contact ${t.action === 'opened' ? 'opens' : 'clicks a link in'} “${nameOf(
        l.campaigns,
        t.campaignId,
        'a campaign',
      )}”`;
    case 'form_submitted':
      return `When someone signs up through “${nameOf(l.forms, t.formId, 'a form')}”`;
    case 'order_placed':
      return 'When a contact places an order in your shop';
    case 'cart_abandoned':
      return 'When a contact abandons a cart in your shop';
  }
}

/** One line saying what a step does. */
export function describeNode(n: AutomationNode, l: Lookups, all: AutomationNode[]): string {
  switch (n.type) {
    case 'send_email': {
      const email = l.emails.find((e) => e.campaignId === n.config.campaignId);
      return email ? email.subject || `${email.name} (no subject yet)` : 'An email';
    }
    case 'wait':
      return `Wait ${plural(n.config.amount, n.config.unit.replace(/s$/, ''))}`;
    case 'condition': {
      const rule = n.config.rule;
      if (rule.kind === 'segment') {
        const count = rule.definition.groups.reduce((s, g) => s + g.conditions.length, 0);
        return `Contact matches ${plural(count, 'condition')}`;
      }
      const target = all.find((x) => x.id === rule.nodeId);
      const subject = target ? describeNode(target, l, all) : 'an email';
      return `${rule.action === 'opened' ? 'Opened' : 'Clicked'} “${subject}”`;
    }
    case 'add_tag':
      return `Add “${nameOf(l.tags, n.config.tagId, 'a tag')}”`;
    case 'remove_tag':
      return `Remove “${nameOf(l.tags, n.config.tagId, 'a tag')}”`;
    case 'update_field': {
      const v = n.config.value;
      const shown = v === null || v === '' ? 'blank' : String(v);
      return `Set ${fieldLabel(n.config.field, l.fields)} to ${shown}`;
    }
    case 'subscribe':
      return `Subscribe to ${nameOf(l.audiences, n.config.audienceId, 'an audience')}`;
    case 'unsubscribe':
      return `Unsubscribe from ${nameOf(l.audiences, n.config.audienceId, 'an audience')}`;
    case 'webhook': {
      try {
        return `POST to ${new URL(n.config.url).host}`;
      } catch {
        return 'POST to an address';
      }
    }
  }
}

export const nodeTitle = (n: AutomationNode) => NODE_LABELS[n.type];
