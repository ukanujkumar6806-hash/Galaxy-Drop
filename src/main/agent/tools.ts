// What the model can do. One plain list, used with every provider.

type Field = { type: 'integer' | 'number' | 'string' | 'boolean'; description: string; enum?: string[] };
type Schema = {
  type: 'object';
  properties: Record<string, Field | { type: 'array'; description: string; items: Schema }>;
  required: string[];
  additionalProperties: false;
};
export interface Tool {
  name: string;
  description: string;
  schema: Schema;
}

const int = (description: string): Field => ({ type: 'integer', description });
const text = (description: string, values?: string[]): Field => ({ type: 'string', description, ...(values && { enum: values }) });
const flag = (description: string): Field => ({ type: 'boolean', description });
const object = (properties: Schema['properties'], required: string[] = []): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const confirm = text(
  'Fill this in when the action sends, posts, shares, buys, books, deletes, installs, or changes an account or security setting. Say what will happen, for example "Send this email to Sam". The person must approve it first.',
);
const x = int('Pixels from the left edge of the latest screenshot.');
const y = int('Pixels from the top edge of the latest screenshot.');
const element = int('Number of a control in the latest list.');

export const tools: Tool[] = [
  {
    name: 'press',
    description: 'Press a numbered control: a button, link, checkbox, tab, menu item, list item or field. Prefer this over click whenever the control is in the list.',
    schema: object({ element, confirm }, ['element']),
  },
  {
    name: 'click',
    description: 'Click a point on the screen, for things that are not in the list.',
    schema: object(
      {
        x,
        y,
        button: text('Default left.', ['left', 'right', 'middle']),
        count: int('2 for a double click. Default 1.'),
        modifiers: text('Keys to hold, for example "ctrl" or "shift".'),
        confirm,
      },
      ['x', 'y'],
    ),
  },
  {
    name: 'type',
    description: 'Type text. Give element, or x and y, to click into a field first; leave them out to type where the cursor already is.',
    schema: object(
      {
        text: text('The text, exactly as it should appear.'),
        element,
        x,
        y,
        replace: flag('Select everything in the field first, so the text replaces it.'),
        enter: flag('Press Enter afterwards.'),
        confirm,
      },
      ['text'],
    ),
  },
  {
    name: 'keys',
    description: 'Press a key or shortcut, for example "enter", "ctrl+s", "alt+tab", "win", "pagedown". Often the fastest way.',
    schema: object({ combo: text('Keys joined with +.'), times: int('How many times. Default 1.'), confirm }, ['combo']),
  },
  {
    name: 'scroll',
    description: 'Scroll. Give x and y to scroll the area under that point; leave them out for the middle of the window.',
    schema: object({ direction: text('Which way to look.', ['up', 'down', 'left', 'right']), amount: int('Wheel steps, 1 to 30. 5 is about half a page. Default 5.'), x, y }, ['direction']),
  },
  {
    name: 'drag',
    description: 'Press the mouse at one point, move, and let go at another.',
    schema: object({ x, y, to_x: int('Where to let go, from the left.'), to_y: int('Where to let go, from the top.'), confirm }, ['x', 'y', 'to_x', 'to_y']),
  },
  {
    name: 'open',
    description: 'Open an app by name, a web address, a folder or a file, or bring an open window to the front. Much faster than going through the Start menu.',
    schema: object({ target: text('For example "Notepad", "https://youtube.com", "Downloads", "ms-settings:display".'), confirm }, ['target']),
  },
  {
    name: 'draw',
    description: 'Draw on top of the screen to show the person something. Use it when they ask where something is or how to do it. It does not click anything. Each call replaces the earlier drawing; an empty list clears it.',
    schema: object(
      {
        shapes: {
          type: 'array',
          description: 'What to draw.',
          items: object(
            {
              kind: text('What to draw.', ['circle', 'box', 'arrow', 'label', 'pointer']),
              element: int('Draw around or at this numbered control.'),
              x: int('Without element: left edge for circle and box, the exact spot for arrow, label and pointer.'),
              y: int('Without element: top edge for circle and box, the exact spot for arrow, label and pointer.'),
              w: int('Width, for circle and box.'),
              h: int('Height, for circle and box.'),
              text: text('A few words shown next to it.'),
            },
            ['kind'],
          ),
        },
        answer: text('Your reply to the person, one or two short sentences. Give it when this drawing completes the request; the task then ends here.'),
      },
      ['shapes'],
    ),
  },
  {
    name: 'say',
    description: 'Show the person one short line while you keep working. Use it rarely.',
    schema: object({ text: text('One short sentence.') }, ['text']),
  },
  {
    name: 'wait',
    description: 'Wait for something slow, such as a page or a download. The screen already settles by itself after each step, so you seldom need this.',
    schema: object({ seconds: { type: 'number', description: '0.5 to 15.' } }, ['seconds']),
  },
  {
    name: 'zoom',
    description: 'Look closely at part of the screen, when text is too small to read.',
    schema: object({ x: int('Left edge.'), y: int('Top edge.'), w: int('Width.'), h: int('Height.') }, ['x', 'y', 'w', 'h']),
  },
];

/** Checks a call against its schema. Returns a message for the model, or null if it is fine. */
export function problem(name: string, input: unknown): string | null {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return `There is no tool called ${name}.`;
  return check(tool.schema, input, '');
}

function check(schema: Schema, input: unknown, at: string): string | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return `${at || 'The input'} must be an object.`;
  const given = input as Record<string, unknown>;
  for (const key of schema.required) if (given[key] === undefined) return `${at}${key} is missing.`;
  for (const [key, value] of Object.entries(given)) {
    const field = schema.properties[key];
    if (!field) return `${at}${key} is not a known field.`;
    if (value === null || value === undefined) continue;
    if (field.type === 'array') {
      if (!Array.isArray(value)) return `${at}${key} must be a list.`;
      for (const [i, item] of value.entries()) {
        const wrong = check(field.items, item, `${at}${key}[${i}].`);
        if (wrong) return wrong;
      }
    } else if (field.type === 'integer' || field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${at}${key} must be a number.`;
    } else if (typeof value !== field.type) return `${at}${key} must be a ${field.type}.`;
    else if (field.enum && !field.enum.includes(value as string)) return `${at}${key} must be one of ${field.enum.join(', ')}.`;
  }
  return null;
}
