import assert from 'node:assert/strict';
import { resolveRecipeStepArguments, validateRecipe, validateRunnableRecipe } from '../src/tool_recipes/recipe.ts';

const draft = {
  id: 'text-file-recipe',
  name: 'Transform a text file',
  inputs: [{ name: 'sourcePath', label: 'Source path', type: 'string', required: true }],
  steps: [
    { id: 'read', tool: 'read_text_file', arguments: { path: { $input: 'sourcePath' } } },
    {
      id: 'transform',
      tool: 'transform_text',
      arguments: { text: { $step: 'read', path: 'structuredContent.text' }, prefix: 'done: ' },
    },
  ],
};

const savedRecipe = validateRecipe(JSON.parse(JSON.stringify(draft)));
assert.deepEqual(savedRecipe, draft, 'saved recipe definitions preserve their inputs and ordered calls');
assert.throws(
  () => validateRunnableRecipe({ ...draft, steps: [] }),
  /至少需要一个步骤/,
  'a runnable recipe cannot be saved without steps',
);
assert.deepEqual(
  resolveRecipeStepArguments(savedRecipe, 'read', { sourcePath: '/tmp/input.txt' }, {}),
  { path: '/tmp/input.txt' },
  'named user inputs bind to tool arguments',
);
assert.deepEqual(
  resolveRecipeStepArguments(savedRecipe, 'transform', {}, { read: { structuredContent: { text: 'hello' } } }),
  { text: 'hello', prefix: 'done: ' },
  'the selected earlier output field binds to the next call',
);

const forwardReference = {
  ...draft,
  steps: [
    { id: 'first', tool: 'transform_text', arguments: { text: { $step: 'later', path: 'structuredContent.text' } } },
    { id: 'later', tool: 'read_text_file', arguments: {} },
  ],
};
assert.throws(
  () => resolveRecipeStepArguments(forwardReference, 'first', {}, {}),
  /前一步/,
  'a recipe cannot bind a call to a result that has not run yet',
);

console.log('Tool recipe binding and saved definition checks passed.');
