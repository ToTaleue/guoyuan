import type { Root, RootContent } from 'mdast'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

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
