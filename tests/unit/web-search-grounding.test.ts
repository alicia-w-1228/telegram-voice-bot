import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInteractionInput,
  extractSourcesFromInteraction,
  isSafeCitationHref,
  sanitizeWebSearchSources,
} from '../../server/webSearchGrounding.ts';

describe('webSearchGrounding helpers', () => {
  it('allows only http/https URLs and rejects dangerous schemes', () => {
    const out = sanitizeWebSearchSources([
      { url: 'https://example.com/news', title: 'Example News' },
      { url: 'http://docs.example.org/guide', title: 'Guide' },
      { url: 'javascript:alert(1)', title: 'Evil JS' },
      { url: 'data:text/html,<script>alert(1)</script>', title: 'Data URI' },
      { url: 'file:///etc/passwd', title: 'Local file' },
      { url: 'not-a-url', title: 'Broken' },
    ]);
    assert.deepEqual(out, [
      { url: 'https://example.com/news', title: 'Example News' },
      { url: 'http://docs.example.org/guide', title: 'Guide' },
    ]);
    assert.equal(isSafeCitationHref('https://example.com'), true);
    assert.equal(isSafeCitationHref('javascript:void(0)'), false);
  });

  it('deduplicates, caps count, strips control chars, and falls back to hostname', () => {
    const out = sanitizeWebSearchSources(
      [
        { url: 'https://a.example/1', title: 'Title\nwith\tcontrols' },
        { url: 'https://a.example/1', title: 'Duplicate' },
        { url: 'https://b.example/2', title: '   ' },
        { url: 'https://c.example/3', title: 'Three' },
      ],
      2
    );
    assert.equal(out.length, 2);
    assert.equal(out[0].title, 'Title with controls');
    assert.equal(out[1].title, 'b.example');
  });

  it('extracts url_citation annotations from Interactions API steps', () => {
    const fakeInteraction = {
      steps: [
        { type: 'thought', summary: [{ type: 'text', text: 'thinking' }] },
        {
          type: 'model_output',
          content: [
            {
              type: 'text',
              text: 'Answer text',
              annotations: [
                { type: 'url_citation', url: 'https://news.example/article', title: 'Latest Article' },
                { type: 'url_citation', url: 'javascript:alert(1)', title: 'Bad' },
                { type: 'other_annotation', url: 'https://ignored.example' },
              ],
            },
          ],
        },
      ],
    };
    const sources = extractSourcesFromInteraction(fakeInteraction);
    assert.deepEqual(sources, [
      { url: 'https://news.example/article', title: 'Latest Article' },
    ]);
    assert.deepEqual(extractSourcesFromInteraction(null), []);
  });

  it('builds string input without history and typed steps with history', () => {
    assert.equal(buildInteractionInput([], 'hello'), 'hello');
    const withHistory = buildInteractionInput(
      [
        { role: 'user', text: 'q1' },
        { role: 'model', text: 'a1' },
      ],
      'q2'
    );
    assert.deepEqual(withHistory, [
      { type: 'user_input', content: [{ type: 'text', text: 'q1' }] },
      { type: 'model_output', content: [{ type: 'text', text: 'a1' }] },
      { type: 'user_input', content: [{ type: 'text', text: 'q2' }] },
    ]);
  });
});
