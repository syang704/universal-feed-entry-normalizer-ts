// Core parsing and normalization logic.
//
// Design decision: rather than depend on an XML parser (which would pull in a
// third-party package), we implement a small, deliberately narrow scanner that
// understands exactly the constructs that appear in RSS 2.0 and Atom 1.0
// entries: elements, attributes, CDATA, comments, and the XML declaration.
// This keeps the dependency count at zero and makes the parsing behaviour
// fully deterministic and testable. The trade-off is that we do not support
// arbitrary XML features such as DTDs, entity declarations, or processing
// instructions; those are documented in the README.

// The normalized shape every entry is reduced to. `published` is an ISO-8601
// string (or null) and `authors` is always an array of strings so that callers
// never have to branch on presence.
export const ENTRY_FIELDS = [
  'id',
  'title',
  'link',
  'summary',
  'content',
  'published',
  'updated',
  'authors',
  'categories',
]

// Thrown for input that is not parseable as an XML document.
export class FeedParseError extends Error {
  constructor(message, position) {
    super(message)
    this.name = 'FeedParseError'
    this.position = position
  }
}

// Decode the five predefined XML entities plus numeric character references.
// We intentionally do not consult a DTD: undeclared named entities are left
// verbatim rather than silently dropped, which surfaces malformed input.
function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === '#') {
      const isHex = body[1] === 'x' || body[1] === 'X'
      const digits = isHex ? body.slice(2) : body.slice(1)
      const code = parseInt(digits, isHex ? 16 : 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match
      try {
        return String.fromCodePoint(code)
      } catch {
        return match
      }
    }
    switch (body) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      default:
        return match
    }
  })
}

// A node in the parsed tree. Text content is gathered into `text`, CDATA into
// `cdata`, and children into `children`, preserving document order.
function makeNode(name, attrs) {
  return { name, attrs, children: [], text: '', cdata: '' }
}

// Collapse all descendant text (element text plus CDATA) into a single string.
// Whitespace is trimmed at the edges but internal runs are preserved, because
// feed summaries frequently contain meaningful spacing.
function nodeText(node) {
  let out = node.text + node.cdata
  for (const child of node.children) {
    out += nodeText(child)
  }
  return decodeEntities(out.trim())
}

// Parse an XML string into a list of top-level nodes. We track a byte-ish
// index (actually a JS string index) so errors can point at the offending
// character, which makes debugging malformed feeds far less painful.
function parseXml(source) {
  const roots = []
  const stack = []
  let i = 0
  const len = source.length

  const fail = (msg) => {
    throw new FeedParseError(msg, i)
  }

  while (i < len) {
    const lt = source.indexOf('<', i)
    if (lt === -1) {
      // Trailing text with no enclosing element.
      if (stack.length > 0) stack[stack.length - 1].text += source.slice(i)
      break
    }
    if (lt > i) {
      const chunk = source.slice(i, lt)
      if (stack.length > 0) stack[stack.length - 1].text += chunk
      else if (chunk.trim() !== '') fail('text outside of root element')
    }
    i = lt

    if (source.startsWith('<!--', i)) {
      const end = source.indexOf('-->', i + 4)
      if (end === -1) fail('unterminated comment')
      i = end + 3
      continue
    }
    if (source.startsWith('<![CDATA[', i)) {
      const end = source.indexOf(']]>', i + 9)
      if (end === -1) fail('unterminated CDATA section')
      if (stack.length === 0) fail('CDATA outside of root element')
      stack[stack.length - 1].cdata += source.slice(i + 9, end)
      i = end + 3
      continue
    }
    if (source.startsWith('<?', i)) {
      const end = source.indexOf('?>', i + 2)
      if (end === -1) fail('unterminated processing instruction')
      i = end + 2
      continue
    }
    if (source.startsWith('<!', i)) {
      // DOCTYPE and friends: skip to the matching '>'.
      const end = source.indexOf('>', i + 2)
      if (end === -1) fail('unterminated declaration')
      i = end + 1
      continue
    }

    const gt = findTagEnd(source, i + 1)
    if (gt === -1) fail('unterminated tag')
    const raw = source.slice(i + 1, gt)
    i = gt + 1

    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim()
      if (stack.length === 0) fail(`unexpected closing tag </${name}>`)
      const open = stack.pop()
      if (open.name !== name) {
        fail(`mismatched closing tag </${name}>, expected </${open.name}>`)
      }
      continue
    }

    const selfClosing = raw.endsWith('/')
    const body = selfClosing ? raw.slice(0, -1) : raw
    const { name, attrs } = parseTagBody(body, fail)
    const node = makeNode(name, attrs)
    if (stack.length > 0) stack[stack.length - 1].children.push(node)
    else roots.push(node)
    if (!selfClosing) stack.push(node)
  }

  if (stack.length > 0) {
    throw new FeedParseError(`unclosed element <${stack[stack.length - 1].name}>`, len)
  }
  return roots
}

// Find the '>' that terminates a tag, ignoring any inside quoted attribute
// values. Attribute values may legally contain '>'.
function findTagEnd(source, from) {
  let quote = null
  for (let i = from; i < source.length; i++) {
    const c = source[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'") {
      quote = c
    } else if (c === '>') {
      return i
    }
  }
  return -1
}

// Split a tag body into a name and an attribute map. Quoted values are
// required; unquoted attribute values are not valid XML and we reject them.
function parseTagBody(body, fail) {
  const trimmed = body.trim()
  const nameMatch = /^([^\s/>]+)/.exec(trimmed)
  if (!nameMatch) fail('empty tag')
  const name = nameMatch[1]
  const attrs = {}
  let rest = trimmed.slice(name.length)
  while (rest.length > 0) {
    rest = rest.replace(/^\s+/, '')
    if (rest.length === 0) break
    const m = /^([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/.exec(rest)
    if (!m) fail(`malformed attribute in <${name}>`)
    const key = m[1]
    const value = m[3] !== undefined ? m[3] : m[4]
    attrs[key] = decodeEntities(value)
    rest = rest.slice(m[0].length)
  }
  return { name, attrs }
}

// Find the first direct child with the given local name. Namespaces are
// stripped so that <atom:title> and <title> are treated identically; feeds in
// the wild are inconsistent about prefixes.
function childByName(node, name) {
  for (const child of node.children) {
    if (localName(child.name) === name) return child
  }
  return null
}

function childrenByName(node, name) {
  return node.children.filter((child) => localName(child.name) === name)
}

function localName(name) {
  const colon = name.indexOf(':')
  return colon === -1 ? name : name.slice(colon + 1)
}

// Atom <link> elements carry a rel attribute; the canonical link is the one
// with rel="alternate" or no rel at all. We prefer alternate, then fall back
// to the first link we can find.
function atomLink(node) {
  const links = childrenByName(node, 'link')
  let fallback = null
  for (const link of links) {
    const rel = link.attrs.rel
    const href = link.attrs.href
    if (!href) continue
    if (rel === undefined || rel === 'alternate') return href
    if (fallback === null) fallback = href
  }
  return fallback
}

// Normalize a Date-like value to ISO-8601, returning null when the input is
// absent or unparseable. We never throw on a bad date: a feed with one broken
// timestamp should still yield usable entries.
function toIso(value) {
  if (value === undefined || value === null) return null
  const trimmed = String(value).trim()
  if (trimmed === '') return null
  const ms = Date.parse(trimmed)
  if (Number.isNaN(ms)) return null
  return new Date(ms).toISOString()
}

// Extract a person's name from an Atom author/person construct. The <name>
// child is preferred; if absent we fall back to the element's text content so
// that RSS <author> (which is plain text) still works through the same path.
function personName(node) {
  const nameNode = childByName(node, 'name')
  if (nameNode) {
    const text = nodeText(nameNode)
    if (text !== '') return text
  }
  const text = nodeText(node)
  return text === '' ? null : text
}

function collectAuthors(node) {
  const authors = []
  for (const child of node.children) {
    const local = localName(child.name)
    if (local === 'author' || local === 'creator') {
      const name = personName(child)
      if (name) authors.push(name)
    }
  }
  // Deduplicate while preserving order: feeds often repeat the same author.
  return [...new Set(authors)]
}

function collectCategories(node) {
  const categories = []
  for (const child of node.children) {
    if (localName(child.name) !== 'category') continue
    // Atom uses a term attribute; RSS uses element text.
    const value = child.attrs.term !== undefined ? child.attrs.term : nodeText(child)
    const trimmed = value.trim()
    if (trimmed !== '') categories.push(trimmed)
  }
  return [...new Set(categories)]
}

// Build the normalized entry from a parsed element. The `kind` argument tells
// us whether we are looking at RSS or Atom, which affects link extraction and
// which element names carry the body.
function normalizeNode(node, kind) {
  const entry = {
    id: null,
    title: null,
    link: null,
    summary: null,
    content: null,
    published: null,
    updated: null,
    authors: [],
    categories: [],
  }

  const titleNode = childByName(node, 'title')
  if (titleNode) entry.title = nodeText(titleNode) || null

  if (kind === 'atom') {
    const idNode = childByName(node, 'id')
    if (idNode) entry.id = nodeText(idNode) || null
    entry.link = atomLink(node)
    const summaryNode = childByName(node, 'summary')
    if (summaryNode) entry.summary = nodeText(summaryNode) || null
    const contentNode = childByName(node, 'content')
    if (contentNode) entry.content = nodeText(contentNode) || null
    const publishedNode = childByName(node, 'published')
    if (publishedNode) entry.published = toIso(nodeText(publishedNode))
    const updatedNode = childByName(node, 'updated')
    if (updatedNode) entry.updated = toIso(nodeText(updatedNode))
  } else {
    const guidNode = childByName(node, 'guid')
    if (guidNode) entry.id = nodeText(guidNode) || null
    const linkNode = childByName(node, 'link')
    if (linkNode) {
      // RSS <link> is text, but some feeds emit href attributes.
      const text = nodeText(linkNode)
      entry.link = text !== '' ? text : linkNode.attrs.href || null
    }
    const descriptionNode = childByName(node, 'description')
    if (descriptionNode) entry.summary = nodeText(descriptionNode) || null
    const encodedNode = childByName(node, 'encoded')
    if (encodedNode) entry.content = nodeText(encodedNode) || null
    const pubDateNode = childByName(node, 'pubDate')
    if (pubDateNode) entry.published = toIso(nodeText(pubDateNode))
    const dateNode = childByName(node, 'date')
    if (dateNode) entry.updated = toIso(nodeText(dateNode))
  }

  entry.authors = collectAuthors(node)
  entry.categories = collectCategories(node)
  return entry
}

// Decide whether a parsed root element is an Atom feed/entry or an RSS one.
// We look at the element name and, failing that, the presence of an xmlns
// attribute pointing at the Atom namespace.
function classify(node) {
  const local = localName(node.name)
  if (local === 'feed' || local === 'entry') return 'atom'
  if (local === 'rss' || local === 'rdf' || local === 'channel') return 'rss'
  const xmlns = node.attrs.xmlns || ''
  if (xmlns.includes('Atom')) return 'atom'
  return 'rss'
}

// Find the element that actually holds the entries. Atom puts entries directly
// under <feed>; RSS nests them under <channel>.
function entryContainer(root, kind) {
  if (kind === 'atom') return root
  const channel = childByName(root, 'channel')
  return channel || root
}

function entryElements(root, kind) {
  const container = entryContainer(root, kind)
  const wanted = kind === 'atom' ? 'entry' : 'item'
  return childrenByName(container, wanted)
}

/**
 * Parse a complete feed document and return its entries in normalized form.
 *
 * We accept either an RSS or an Atom document and return a plain object with a
 * `type` discriminator plus the normalized entries. Throws FeedParseError when
 * the document is not well-formed XML.
 */
export function normalizeFeed(xml) {
  if (typeof xml !== 'string') {
    throw new FeedParseError('feed input must be a string', 0)
  }
  const roots = parseXml(xml)
  if (roots.length === 0) {
    throw new FeedParseError('no root element found', 0)
  }
  const root = roots[0]
  const kind = classify(root)
  const entries = entryElements(root, kind).map((node) => normalizeNode(node, kind))
  return { type: kind, entries }
}

/**
 * Parse a single entry fragment (an <entry> or <item> element) into the
 * normalized shape. This is useful when a caller has already extracted the
 * entry element from a larger document.
 */
export function normalizeEntry(xml) {
  if (typeof xml !== 'string') {
    throw new FeedParseError('entry input must be a string', 0)
  }
  const roots = parseXml(xml)
  if (roots.length === 0) {
    throw new FeedParseError('no root element found', 0)
  }
  const root = roots[0]
  const local = localName(root.name)
  const kind = local === 'entry' ? 'atom' : 'rss'
  return normalizeNode(root, kind)
}
