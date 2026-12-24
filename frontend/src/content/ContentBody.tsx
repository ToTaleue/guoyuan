import type { PhrasingContent, Root, RootContent } from 'mdast'
import type { ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { HighlightSegment } from './content-data'

type Span = readonly number[]

function offsetRange(text: string, span?: Span) {
  if (!span || span.length !== 2) return undefined
  const [start, end] = span
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return undefined
  const characters = Array.from(text)
  if (end > characters.length) return undefined
  return [characters.slice(0, start).join('').length, characters.slice(0, end).join('').length] as const
}

export function EvidenceText({ text, span }: { text: string; span?: Span }) {
  const range = offsetRange(text, span)
  if (!range) return <>{text}</>
  const [start, end] = range
  return <>{text.slice(0, start)}<mark data-evidence-target>{text.slice(start, end)}</mark>{text.slice(end)}</>
}

function hasMarkdown(node: Root | RootContent, text: string): boolean {
  switch (node.type) {
    case 'heading': case 'list': case 'blockquote': case 'thematicBreak': case 'code':
    case 'table': case 'emphasis': case 'strong': case 'delete': case 'inlineCode':
    case 'image': case 'imageReference': case 'linkReference':
      return true
    case 'link': {
      const offset = node.position?.start.offset
      // An ordinary URL gains a link node from GFM. Only written link syntax signals Markdown.
      return offset !== undefined && (text[offset] === '[' || text[offset] === '<')
    }
    default:
      return 'children' in node && node.children.some(child => hasMarkdown(child, text))
  }
}

function evidenceBlock(node: Root | RootContent, start: number): RootContent | undefined {
  const from = node.position?.start.offset
  const to = node.position?.end.offset
  if (from === undefined || to === undefined || start < from || start >= to) return undefined
  switch (node.type) {
    case 'paragraph': case 'heading': case 'code': case 'tableCell': case 'listItem':
      return node
    default:
      if ('children' in node) {
        for (const child of node.children) {
          const match = evidenceBlock(child, start)
          if (match) return match
        }
      }
      return undefined
  }
}

export function ContentBody({ text, format, span }: { text: string; format: string; span?: Span }) {
  const range = offsetRange(text, span)
  function prepareBody() {
    return (tree: Root) => {
      if (format !== 'markdown' && !hasMarkdown(tree, text)) {
        const children: Extract<RootContent, { type: 'paragraph' }>['children'] = [{ type: 'text', value: text }]
        if (range) {
          const [start, end] = range
          children.splice(0, 1,
            { type: 'text', value: text.slice(0, start) },
            { type: 'emphasis', data: { hName: 'mark', hProperties: { dataEvidenceTarget: '' } }, children: [{ type: 'text', value: text.slice(start, end) }] },
            { type: 'text', value: text.slice(end) })
        }
        tree.children = [{ type: 'paragraph', data: { hName: 'div', hProperties: { className: ['cp-source-text'] } }, children }]
      } else if (range) {
        const block = evidenceBlock(tree, range[0])
        if (block) block.data = { ...block.data, hProperties: { dataEvidenceTarget: '' } }
      }
    }
  }

  return <div className="cp-markdown">
    <Markdown skipHtml remarkPlugins={[[remarkGfm, { singleTilde: false }], prepareBody]} components={{
      table: ({ children }) => <div className="cp-markdown-table"><table>{children}</table></div>,
      img: ({ alt }) => alt ? <span>{alt}</span> : null,
    }}>{text}</Markdown>
  </div>
}

function previewText(value: string, matched: boolean): PhrasingContent {
  const text = { type: 'text', value } as const
  return matched ? { type: 'emphasis', data: { hName: 'mark' }, children: [text] } : text
}

type HighlightRange = readonly [number, number]

function highlightParts(value: string, raw: string, start: number, ranges: HighlightRange[]) {
  const parts: HighlightSegment[] = []
  let cursor = 0
  for (const [from, to] of ranges) {
    const left = Math.max(from - start, 0)
    const right = Math.min(to - start, raw.length)
    if (left >= right) continue
    const match = raw.slice(left, right)
    // Markdown escapes and entities can change the parsed node's text length.
    const offset = raw === value ? left : value.indexOf(match, cursor)
    if (offset < cursor) continue
    if (offset > cursor) parts.push({ text: value.slice(cursor, offset), matched: false })
    parts.push({ text: match, matched: true })
    cursor = offset + match.length
  }
  if (!cursor) return undefined
  if (cursor < value.length) parts.push({ text: value.slice(cursor), matched: false })
  return parts
}

function highlightPreview(node: Root | RootContent, text: string, ranges: HighlightRange[]) {
  if (!('children' in node)) return
  const children: RootContent[] = node.children
  for (let index = children.length - 1; index >= 0; index--) {
    const child = children[index]
    if (child.type !== 'text' && child.type !== 'inlineCode') {
      highlightPreview(child, text, ranges)
      continue
    }
    const start = child.position?.start.offset
    const end = child.position?.end.offset
    if (start === undefined || end === undefined) continue
    const parts = highlightParts(child.value, text.slice(start, end), start, ranges)
    if (!parts) continue
    const marked = parts.map(part => previewText(part.text, part.matched))
    if (child.type === 'inlineCode') {
      children[index] = { type: 'emphasis', data: { hName: 'code' }, children: marked }
    } else {
      children.splice(index, 1, ...marked)
    }
  }
}

function PreviewBlock({ children }: { children?: ReactNode }) {
  return <span>{children}{' '}</span>
}

function PreviewHeading({ children }: { children?: ReactNode }) {
  return <><strong>{children}</strong>{' '}</>
}

export function ContentPreview({ text, segments }: { text: string; segments?: HighlightSegment[] }) {
  function preparePreview() {
    return (tree: Root) => {
      if (!hasMarkdown(tree, text)) {
        tree.children = [{ type: 'paragraph', children: segments?.map(part => previewText(part.text, part.matched)) ?? [previewText(text, false)] }]
        return
      }
      if (!segments) return
      const ranges: HighlightRange[] = []
      let offset = 0
      for (const part of segments) {
        const end = offset + part.text.length
        if (part.matched) ranges.push([offset, end])
        offset = end
      }
      highlightPreview(tree, text, ranges)
    }
  }

  return <Markdown skipHtml remarkPlugins={[[remarkGfm, { singleTilde: false }], preparePreview]} components={{
    p: PreviewBlock, blockquote: PreviewBlock, pre: PreviewBlock,
    ul: PreviewBlock, ol: PreviewBlock, li: PreviewBlock,
    h1: PreviewHeading, h2: PreviewHeading, h3: PreviewHeading, h4: PreviewHeading, h5: PreviewHeading, h6: PreviewHeading,
    table: PreviewBlock, thead: PreviewBlock, tbody: PreviewBlock, tr: PreviewBlock, th: PreviewBlock, td: PreviewBlock,
    a: ({ children }) => <span>{children}</span>, img: ({ alt }) => alt ? <span>{alt}</span> : null,
    hr: () => ' ', br: () => ' ', input: () => null,
  }}>{text}</Markdown>
}
