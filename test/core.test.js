import test from 'node:test'
import assert from 'node:assert/strict'

import {
  normalizeEntry,
  normalizeFeed,
  FeedParseError,
  ENTRY_FIELDS,
} from '../src/index.js'

test('atom entry is normalized into the common shape', () => {
  const xml = `
    <entry xmlns="http://www.w3.org/2005/Atom">
      <id>tag:example.org,2024:1</id>
      <title>Hello &amp; welcome</title>
      <link rel="alternate" href="https://example.org/posts/1"/>
      <summary>A short summary</summary>
      <content type="html">&lt;p&gt;Body&lt;/p&gt;</content>
      <published>2024-01-02T03:04:05Z</published>
      <updated>2024-01-03T00:00:00Z</updated>
      <author><name>Ada Lovelace</name></author>
      <category term="math"/>
      <category term="history"/>
    </entry>`
  const entry = normalizeEntry(xml)
  assert.deepEqual(Object.keys(entry).sort(), [...ENTRY_FIELDS].sort())
  assert.equal(entry.id, 'tag:example.org,2024:1')
  assert.equal(entry.title, 'Hello & welcome')
  assert.equal(entry.link, 'https://example.org/posts/1')
  assert.equal(entry.summary, 'A short summary')
  assert.equal(entry.content, '<p>Body</p>')
  assert.equal(entry.published, '2024-01-02T03:04:05.000Z')
  assert.equal(entry.updated, '2024-01-03T00:00:00.000Z')
  assert.deepEqual(entry.authors, ['Ada Lovelace'])
  assert.deepEqual(entry.categories, ['math', 'history'])
})

test('rss item is normalized into the common shape', () => {
  const xml = `
    <item>
      <title>RSS post</title>
      <link>https://example.org/rss/1</link>
      <guid>urn:uuid:1</guid>
      <description>Desc</description>
      <content:encoded><![CDATA[<p>Full</p>]]></content:encoded>
      <pubDate>Tue, 02 Jan 2024 03:04:05 GMT</pubDate>
      <author>grace@example.org (Grace Hopper)</author>
      <category>compilers</category>
    </item>`
  const entry = normalizeEntry(xml)
  assert.equal(entry.id, 'urn:uuid:1')
  assert.equal(entry.title, 'RSS post')
  assert.equal(entry.link, 'https://example.org/rss/1')
  assert.equal(entry.summary, 'Desc')
  assert.equal(entry.content, '<p>Full</p>')
  assert.equal(entry.published, '2024-01-02T03:04:05.000Z')
  assert.equal(entry.updated, null)
  assert.deepEqual(entry.authors, ['grace@example.org (Grace Hopper)'])
  assert.deepEqual(entry.categories, ['compilers'])
})

test('missing fields become null and empty arrays', () => {
  const entry = normalizeEntry('<entry><title>Only a title</title></entry>')
  assert.equal(entry.title, 'Only a title')
  assert.equal(entry.id, null)
  assert.equal(entry.link, null)
  assert.equal(entry.summary, null)
  assert.equal(entry.content, null)
  assert.equal(entry.published, null)
  assert.equal(entry.updated, null)
  assert.deepEqual(entry.authors, [])
  assert.deepEqual(entry.categories, [])
})

test('unparseable dates are null rather than throwing', () => {
  const entry = normalizeEntry('<entry><published>not a date</published></entry>')
  assert.equal(entry.published, null)
})

test('atom link prefers rel=alternate over other rels', () => {
  const xml = `
    <entry>
      <link rel="self" href="https://example.org/self"/>
      <link rel="alternate" href="https://example.org/canonical"/>
      <link rel="enclosure" href="https://example.org/audio.mp3"/>
    </entry>`
  const entry = normalizeEntry(xml)
  assert.equal(entry.link, 'https://example.org/canonical')
})

test('atom link falls back to the first link when no alternate exists', () => {
  const xml = `
    <entry>
      <link rel="self" href="https://example.org/self"/>
      <link rel="enclosure" href="https://example.org/audio.mp3"/>
    </entry>`
  const entry = normalizeEntry(xml)
  assert.equal(entry.link, 'https://example.org/self')
})

test('namespaced element names are reduced to their local name', () => {
  const xml = `
    <atom:entry xmlns:atom="http://www.w3.org/2005/Atom">
      <atom:title>Namespaced</atom:title>
      <atom:id>urn:1</atom:id>
    </atom:entry>`
  const entry = normalizeEntry(xml)
  assert.equal(entry.title, 'Namespaced')
  assert.equal(entry.id, 'urn:1')
})

test('duplicate authors and categories are deduplicated in order', () => {
  const xml = `
    <entry>
      <author><name>Ada</name></author>
      <author><name>Ada</name></author>
      <author><name>Grace</name></author>
      <category term="a"/>
      <category term="a"/>
      <category term="b"/>
    </entry>`
  const entry = normalizeEntry(xml)
  assert.deepEqual(entry.authors, ['Ada', 'Grace'])
  assert.deepEqual(entry.categories, ['a', 'b'])
})

test('normalizeFeed extracts entries from an atom feed', () => {
  const xml = `
    <feed xmlns="http://www.w3.org/2005/Atom">
      <title>Feed</title>
      <entry><title>One</title></entry>
      <entry><title>Two</title></entry>
    </feed>`
  const result = normalizeFeed(xml)
  assert.equal(result.type, 'atom')
  assert.equal(result.entries.length, 2)
  assert.deepEqual(
    result.entries.map((e) => e.title),
    ['One', 'Two'],
  )
})

test('normalizeFeed extracts entries from an rss feed nested in channel', () => {
  const xml = `
    <rss version="2.0">
      <channel>
        <title>Feed</title>
        <item><title>One</title></item>
        <item><title>Two</title></item>
      </channel>
    </rss>`
  const result = normalizeFeed(xml)
  assert.equal(result.type, 'rss')
  assert.deepEqual(
    result.entries.map((e) => e.title),
    ['One', 'Two'],
  )
})

test('comments and processing instructions are ignored', () => {
  const xml = `<?xml version="1.0"?>
    <!-- a comment -->
    <entry>
      <!-- inner comment -->
      <title>Kept</title>
    </entry>`
  const entry = normalizeEntry(xml)
  assert.equal(entry.title, 'Kept')
})

test('malformed xml throws FeedParseError with a position', () => {
  assert.throws(
    () => normalizeEntry('<entry><title>oops</entry>'),
    (err) => {
      assert.ok(err instanceof FeedParseError)
      assert.equal(typeof err.position, 'number')
      return true
    },
  )
})

test('non-string input throws FeedParseError', () => {
  assert.throws(() => normalizeEntry(null), FeedParseError)
  assert.throws(() => normalizeFeed(42), FeedParseError)
})

test('numeric character references are decoded', () => {
  const entry = normalizeEntry('<entry><title>&#65;&#x42;</title></entry>')
  assert.equal(entry.title, 'AB')
})
