/**
 * Parser XML mínimo, estrito e não avaliativo para pacotes OOXML (.xlsx).
 * Rejeita explicitamente <!DOCTYPE e <!ENTITY para impedir XXE / Billion Laughs (CA-34).
 */

export interface XmlNode {
  readonly tag: string
  readonly attrs: Readonly<Record<string, string>>
  readonly children: readonly XmlNode[]
  readonly text: string
}

const FORBIDDEN_XML_DECLARATION_REGEX = /<!\s*(?:DOCTYPE|ENTITY)\b/i
const OOXML_ESCAPE_REGEX = /_x([0-9A-Fa-f]{4})_/g

export function decodeXmlEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g,
    (match, entity: string) => {
      switch (entity) {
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
        default: {
          if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = Number.parseInt(entity.slice(2), 16)
            return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
              ? String.fromCodePoint(code)
              : match
          }
          if (entity.startsWith('#')) {
            const code = Number.parseInt(entity.slice(1), 10)
            return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
              ? String.fromCodePoint(code)
              : match
          }
          return match
        }
      }
    },
  )
}

export function decodeOoxmlString(value: string): string {
  return value.replace(OOXML_ESCAPE_REGEX, (match, hex: string) => {
    const code = Number.parseInt(hex, 16)
    if (code === 0x000a || code === 0x000d || code === 0x0009 || (code >= 0x20 && code <= 0xd7ff)) {
      return String.fromCharCode(code)
    }
    return match
  })
}

function stripNamespacePrefix(name: string): string {
  const idx = name.indexOf(':')
  return idx >= 0 ? name.slice(idx + 1) : name
}

interface MutableXmlNode {
  tag: string
  attrs: Record<string, string>
  children: MutableXmlNode[]
  textParts: string[]
}

function finalizeNode(node: MutableXmlNode): XmlNode {
  return {
    tag: node.tag,
    attrs: node.attrs,
    children: node.children.map(finalizeNode),
    text: node.textParts.join(''),
  }
}

function parseAttributes(attrSlice: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null) as Record<string, string>
  const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match: RegExpExecArray | null
  while ((match = attrRegex.exec(attrSlice)) !== null) {
    const rawName = match[1] ?? ''
    const rawVal = match[2] ?? match[3] ?? ''
    const decodedVal = decodeXmlEntities(rawVal)
    const localName = stripNamespacePrefix(rawName)
    if (rawName !== '__proto__' && rawName !== 'constructor' && rawName !== 'prototype') {
      attrs[rawName] = decodedVal
    }
    if (localName !== '__proto__' && localName !== 'constructor' && localName !== 'prototype') {
      attrs[localName] = decodedVal
    }
  }
  return attrs
}

export function parseSafeXml(xmlText: string): XmlNode {
  if (FORBIDDEN_XML_DECLARATION_REGEX.test(xmlText)) {
    throw new Error('XML inseguro detectado (DOCTYPE/ENTITY não permitido).')
  }

  // Remove BOM se presente
  const source = xmlText.startsWith('\uFEFF') ? xmlText.slice(1) : xmlText
  const length = source.length
  let pos = 0
  const stack: MutableXmlNode[] = []
  let root: MutableXmlNode | null = null

  while (pos < length) {
    const lt = source.indexOf('<', pos)
    if (lt === -1) {
      const trailing = source.slice(pos)
      if (stack.length > 0 && trailing.length > 0) {
        stack[stack.length - 1]!.textParts.push(decodeXmlEntities(trailing))
      }
      break
    }

    if (lt > pos && stack.length > 0) {
      stack[stack.length - 1]!.textParts.push(decodeXmlEntities(source.slice(pos, lt)))
    }

    // Comentário XML <!-- ... -->
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4)
      if (end === -1) {
        throw new Error('Comentário XML malformado.')
      }
      pos = end + 3
      continue
    }

    // CDATA <![CDATA[ ... ]]>
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9)
      if (end === -1) {
        throw new Error('Bloco CDATA XML malformado.')
      }
      if (stack.length > 0) {
        stack[stack.length - 1]!.textParts.push(source.slice(lt + 9, end))
      }
      pos = end + 3
      continue
    }

    // Processing instruction <?xml ... ?>
    if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2)
      if (end === -1) {
        throw new Error('Declaração XML malformada.')
      }
      pos = end + 2
      continue
    }

    // Encontra fechamento da tag ignorando '>' dentro de aspas
    let gt = -1
    let quote: '"' | "'" | null = null
    for (let i = lt + 1; i < length; i += 1) {
      const ch = source[i]
      if (quote) {
        if (ch === quote) {
          quote = null
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        gt = i
        break
      }
    }

    if (gt === -1) {
      throw new Error('Tag XML não fechada.')
    }

    const inside = source.slice(lt + 1, gt).trim()
    pos = gt + 1

    if (inside.length === 0) {
      throw new Error('Tag XML vazia.')
    }

    // Tag de fechamento </tag>
    if (inside.startsWith('/')) {
      const closeName = stripNamespacePrefix(inside.slice(1).trim())
      const current = stack.pop()
      if (!current || current.tag !== closeName) {
        throw new Error(`Estrutura XML inconsistente ao fechar </${closeName}>.`)
      }
      continue
    }

    const selfClosing = inside.endsWith('/')
    const body = selfClosing ? inside.slice(0, -1).trim() : inside
    const spaceIdx = body.search(/[\s/]/)
    const rawTag = spaceIdx === -1 ? body : body.slice(0, spaceIdx)
    const attrSlice = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1)
    const localTag = stripNamespacePrefix(rawTag)

    if (!/^[A-Za-z_][\w.-]*$/.test(localTag)) {
      throw new Error(`Nome de tag XML inválido: "${rawTag}".`)
    }

    const node: MutableXmlNode = {
      tag: localTag,
      attrs: attrSlice.length > 0 ? parseAttributes(attrSlice) : Object.create(null) as Record<string, string>,
      children: [],
      textParts: [],
    }

    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(node)
    } else {
      if (root !== null) {
        throw new Error('XML inválido: múltiplos elementos raiz.')
      }
      root = node
    }

    if (!selfClosing) {
      if (stack.length > 64) {
        throw new Error('Profundidade máxima de XML excedida.')
      }
      stack.push(node)
    }
  }

  if (stack.length > 0 || !root) {
    throw new Error('XML incompleto ou corrompido.')
  }

  return finalizeNode(root)
}

export function findChildren(node: XmlNode, tag: string): readonly XmlNode[] {
  return node.children.filter((child) => child.tag === tag)
}

export function findFirstChild(node: XmlNode, tag: string): XmlNode | null {
  return node.children.find((child) => child.tag === tag) ?? null
}

export function collectDescendantText(node: XmlNode, targetTag: string): string {
  const parts: string[] = []
  function visit(current: XmlNode) {
    if (current.tag === targetTag) {
      parts.push(current.text)
    }
    for (const child of current.children) {
      visit(child)
    }
  }
  visit(node)
  return decodeOoxmlString(parts.join(''))
}
