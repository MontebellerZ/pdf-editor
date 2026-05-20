import {
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
  useMemo,
  useRef,
  useState,
} from 'react'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist'
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import './App.css'

GlobalWorkerOptions.workerSrc = pdfWorker

interface PagePreview {
  pageNumber: number
  width: number
  height: number
  previewUrl: string
}

interface TextAnnotation {
  id: string
  pageNumber: number
  x: number
  y: number
  text: string
  fontSize: number
  color: string
}

interface DragState {
  id: string
  pageNumber: number
  pointerId: number
  deltaX: number
  deltaY: number
}

const MIN_ZOOM = 0.55
const MAX_ZOOM = 2.2
const ZOOM_STEP = 0.1

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

const createId = () => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID()
  }

  return `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
}

const createAnnotation = (
  pageNumber: number,
  x: number,
  y: number,
): TextAnnotation => ({
  id: createId(),
  pageNumber,
  x,
  y,
  text: 'Novo texto',
  fontSize: 18,
  color: '#0f172a',
})

const toRgbColor = (hexColor: string) => {
  const cleaned = hexColor.trim().replace('#', '')

  if (!/^([\da-f]{3}|[\da-f]{6})$/i.test(cleaned)) {
    return { r: 0, g: 0, b: 0 }
  }

  const expanded =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((char) => `${char}${char}`)
          .join('')
      : cleaned

  const value = Number.parseInt(expanded, 16)

  return {
    r: ((value >> 16) & 255) / 255,
    g: ((value >> 8) & 255) / 255,
    b: (value & 255) / 255,
  }
}

const toEditedName = (fileName: string) => {
  const withoutExt = fileName.replace(/\.pdf$/i, '')
  const baseName = withoutExt.length > 0 ? withoutExt : 'documento'

  return `${baseName}-editado.pdf`
}

function App() {
  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(null)
  const [pages, setPages] = useState<PagePreview[]>([])
  const [annotations, setAnnotations] = useState<TextAnnotation[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [fileName, setFileName] = useState('documento.pdf')
  const [targetPage, setTargetPage] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [placingMode, setPlacingMode] = useState(false)
  const [dragState, setDragState] = useState<DragState | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pageRefs = useRef<Record<number, HTMLDivElement | null>>({})

  const hasDocument = pages.length > 0 && sourceBytes !== null

  const pageLookup = useMemo(() => {
    const map = new Map<number, PagePreview>()

    for (const page of pages) {
      map.set(page.pageNumber, page)
    }

    return map
  }, [pages])

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, TextAnnotation[]>()

    for (const annotation of annotations) {
      const list = map.get(annotation.pageNumber)

      if (list) {
        list.push(annotation)
      } else {
        map.set(annotation.pageNumber, [annotation])
      }
    }

    return map
  }, [annotations])

  const selectedAnnotation = useMemo(
    () => annotations.find((item) => item.id === selectedId) ?? null,
    [annotations, selectedId],
  )

  const selectedPage = useMemo(() => {
    if (!selectedAnnotation) {
      return null
    }

    return pageLookup.get(selectedAnnotation.pageNumber) ?? null
  }, [pageLookup, selectedAnnotation])

  const updateSelectedAnnotation = (patch: Partial<TextAnnotation>) => {
    if (!selectedAnnotation) {
      return
    }

    setAnnotations((current) =>
      current.map((item) =>
        item.id === selectedAnnotation.id ? { ...item, ...patch } : item,
      ),
    )
  }

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''

    if (!file) {
      return
    }

    setError(null)
    setLoading(true)

    try {
      const rawBuffer = await file.arrayBuffer()
      const originalBytes = new Uint8Array(rawBuffer.slice(0))
      const renderBytes = new Uint8Array(rawBuffer.slice(0))
      const pdf = await getDocument({ data: renderBytes }).promise
      const renderedPages: PagePreview[] = []

      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber)
        const fullViewport = page.getViewport({ scale: 1.5 })
        const baseViewport = page.getViewport({ scale: 1 })
        const canvas = document.createElement('canvas')
        const context = canvas.getContext('2d')

        if (!context) {
          throw new Error('Nao foi possivel preparar o canvas para renderizacao.')
        }

        canvas.width = Math.floor(fullViewport.width)
        canvas.height = Math.floor(fullViewport.height)

        await page.render({
          canvas,
          canvasContext: context,
          viewport: fullViewport,
        }).promise

        renderedPages.push({
          pageNumber,
          width: baseViewport.width,
          height: baseViewport.height,
          previewUrl: canvas.toDataURL('image/png'),
        })
      }

      setSourceBytes(originalBytes)
      setPages(renderedPages)
      setAnnotations([])
      setSelectedId(null)
      setTargetPage(1)
      setZoom(1)
      setPlacingMode(false)
      setFileName(file.name)
    } catch (unknownError) {
      const message =
        unknownError instanceof Error
          ? unknownError.message
          : 'Falha ao carregar o PDF.'

      setError(message)
      setSourceBytes(null)
      setPages([])
      setAnnotations([])
      setSelectedId(null)
    } finally {
      setLoading(false)
    }
  }

  const addAnnotation = (annotation: TextAnnotation) => {
    setAnnotations((current) => [...current, annotation])
    setSelectedId(annotation.id)
  }

  const handleQuickAdd = () => {
    if (!hasDocument) {
      return
    }

    const page = pageLookup.get(targetPage) ?? pages[0]

    if (!page) {
      return
    }

    const annotation = createAnnotation(
      page.pageNumber,
      clamp(page.width * 0.1, 0, page.width - 20),
      clamp(page.height * 0.14, 0, page.height - 20),
    )

    addAnnotation(annotation)
  }

  const handlePageClick = (
    page: PagePreview,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if ((event.target as HTMLElement).closest('.text-item')) {
      return
    }

    setSelectedId(null)

    if (!placingMode) {
      return
    }

    const bounds = event.currentTarget.getBoundingClientRect()
    const scale = bounds.width / page.width
    const x = clamp((event.clientX - bounds.left) / scale, 0, page.width - 20)
    const y = clamp((event.clientY - bounds.top) / scale, 0, page.height - 20)

    addAnnotation(createAnnotation(page.pageNumber, x, y))
    setTargetPage(page.pageNumber)
    setPlacingMode(false)
  }

  const handlePointerStart = (
    annotation: TextAnnotation,
    page: PagePreview,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0) {
      return
    }

    const container = pageRefs.current[page.pageNumber]

    if (!container) {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    setSelectedId(annotation.id)

    const bounds = container.getBoundingClientRect()
    const scale = bounds.width / page.width
    const pointerX = (event.clientX - bounds.left) / scale
    const pointerY = (event.clientY - bounds.top) / scale

    setDragState({
      id: annotation.id,
      pageNumber: page.pageNumber,
      pointerId: event.pointerId,
      deltaX: pointerX - annotation.x,
      deltaY: pointerY - annotation.y,
    })

    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const handlePointerMove = (
    annotation: TextAnnotation,
    page: PagePreview,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (
      !dragState ||
      dragState.id !== annotation.id ||
      dragState.pageNumber !== page.pageNumber ||
      dragState.pointerId !== event.pointerId
    ) {
      return
    }

    const container = pageRefs.current[page.pageNumber]

    if (!container) {
      return
    }

    event.preventDefault()

    const bounds = container.getBoundingClientRect()
    const scale = bounds.width / page.width
    const pointerX = (event.clientX - bounds.left) / scale
    const pointerY = (event.clientY - bounds.top) / scale

    const nextX = clamp(pointerX - dragState.deltaX, 0, page.width - 10)
    const nextY = clamp(pointerY - dragState.deltaY, 0, page.height - 10)

    setAnnotations((current) =>
      current.map((item) =>
        item.id === annotation.id ? { ...item, x: nextX, y: nextY } : item,
      ),
    )
  }

  const handlePointerEnd = (
    annotation: TextAnnotation,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (
      !dragState ||
      dragState.id !== annotation.id ||
      dragState.pointerId !== event.pointerId
    ) {
      return
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }

    setDragState(null)
  }

  const handleDeleteSelected = () => {
    if (!selectedAnnotation) {
      return
    }

    setAnnotations((current) =>
      current.filter((item) => item.id !== selectedAnnotation.id),
    )
    setSelectedId(null)
  }

  const handleDuplicateSelected = () => {
    if (!selectedAnnotation) {
      return
    }

    const page = pageLookup.get(selectedAnnotation.pageNumber)

    if (!page) {
      return
    }

    const copy: TextAnnotation = {
      ...selectedAnnotation,
      id: createId(),
      x: clamp(selectedAnnotation.x + 24, 0, page.width - 10),
      y: clamp(selectedAnnotation.y + 24, 0, page.height - 10),
    }

    setAnnotations((current) => [...current, copy])
    setSelectedId(copy.id)
  }

  const handleSelectedPageChange = (pageNumber: number) => {
    if (!selectedAnnotation) {
      return
    }

    const target = pageLookup.get(pageNumber)

    if (!target) {
      return
    }

    setAnnotations((current) =>
      current.map((item) => {
        if (item.id !== selectedAnnotation.id) {
          return item
        }

        return {
          ...item,
          pageNumber,
          x: clamp(item.x, 0, target.width - 10),
          y: clamp(item.y, 0, target.height - 10),
        }
      }),
    )
  }

  const handleDownload = async () => {
    if (!sourceBytes || pages.length === 0) {
      return
    }

    setError(null)
    setLoading(true)

    try {
      if (sourceBytes.byteLength < 5) {
        throw new Error('O arquivo PDF original nao esta disponivel para exportacao. Recarregue o PDF.')
      }

      const sourceBytesForExport = sourceBytes.slice()
      const pdfDoc = await PDFDocument.load(sourceBytesForExport)
      const font = await pdfDoc.embedFont(StandardFonts.Helvetica)
      const pageCount = pdfDoc.getPageCount()

      for (const annotation of annotations) {
        const pageIndex = annotation.pageNumber - 1

        if (pageIndex < 0 || pageIndex >= pageCount) {
          continue
        }

        const page = pdfDoc.getPage(pageIndex)
        const { r, g, b } = toRgbColor(annotation.color)

        page.drawText(annotation.text.length > 0 ? annotation.text : ' ', {
          x: annotation.x,
          y: clamp(
            page.getHeight() - annotation.y - annotation.fontSize,
            0,
            page.getHeight() - annotation.fontSize,
          ),
          size: annotation.fontSize,
          lineHeight: annotation.fontSize * 1.18,
          maxWidth: Math.max(20, page.getWidth() - annotation.x - 12),
          color: rgb(r, g, b),
          font,
        })
      }

      const updatedBytes = await pdfDoc.save()
        const downloadBuffer = new ArrayBuffer(updatedBytes.byteLength)
        new Uint8Array(downloadBuffer).set(updatedBytes)
        const blob = new Blob([downloadBuffer], { type: 'application/pdf' })
      const objectUrl = URL.createObjectURL(blob)
      const link = document.createElement('a')

      link.href = objectUrl
      link.download = toEditedName(fileName)
      link.click()

      URL.revokeObjectURL(objectUrl)
    } catch (unknownError) {
      const message =
        unknownError instanceof Error
          ? unknownError.message
          : 'Falha ao exportar o arquivo.'

      setError(message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <p className="eyebrow">PDF Studio</p>
          <h1>Editor de PDF</h1>
          <p>Upload, adicao de textos, edicao visual e exportacao final.</p>
        </div>

        <div className="toolbar">
          <label className="file-input">
            <input
              type="file"
              accept="application/pdf"
              onChange={handleFileChange}
              disabled={loading}
            />
            <span>{hasDocument ? 'Trocar PDF' : 'Selecionar PDF'}</span>
          </label>

          <button
            type="button"
            className="ghost"
            onClick={handleQuickAdd}
            disabled={!hasDocument || loading}
          >
            Adicionar texto
          </button>

          <button
            type="button"
            className={placingMode ? 'ghost active' : 'ghost'}
            onClick={() => setPlacingMode((state) => !state)}
            disabled={!hasDocument || loading}
          >
            Posicionar no clique: {placingMode ? 'On' : 'Off'}
          </button>

          <div className="zoom-control" aria-label="Controle de zoom">
            <button
              type="button"
              className="mini"
              onClick={() => setZoom((current) => clamp(current - ZOOM_STEP, MIN_ZOOM, MAX_ZOOM))}
              disabled={!hasDocument || loading}
            >
              -
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className="mini"
              onClick={() => setZoom((current) => clamp(current + ZOOM_STEP, MIN_ZOOM, MAX_ZOOM))}
              disabled={!hasDocument || loading}
            >
              +
            </button>
          </div>

          <button
            type="button"
            className="primary"
            onClick={handleDownload}
            disabled={!hasDocument || loading}
          >
            Exportar PDF
          </button>
        </div>

        <div className="status-line" role="status" aria-live="polite">
          <span>
            {loading
              ? 'Processando PDF...'
              : hasDocument
                ? `${pages.length} paginas | ${annotations.length} textos`
                : 'Selecione um PDF para comecar.'}
          </span>
          {error ? <span className="error">{error}</span> : null}
        </div>
      </header>

      <main className="workspace">
        <section className="canvas-area">
          {!hasDocument ? (
            <div className="empty-state">
              <h2>Pronto para editar</h2>
              <p>
                Carregue um arquivo PDF pelo botao acima e use o painel lateral para
                ajustar os textos adicionados.
              </p>
            </div>
          ) : (
            pages.map((page) => {
              const pageAnnotations = annotationsByPage.get(page.pageNumber) ?? []

              return (
                <article className="page-card" key={page.pageNumber}>
                  <div className="page-meta">
                    <span>Pagina {page.pageNumber}</span>
                    <span>{pageAnnotations.length} texto(s)</span>
                  </div>

                  <div
                    className={placingMode ? 'page-stage placing' : 'page-stage'}
                    style={{ width: `${page.width * zoom}px` }}
                    onPointerDown={(event) => handlePageClick(page, event)}
                    onDragStart={(event) => event.preventDefault()}
                    ref={(node) => {
                      pageRefs.current[page.pageNumber] = node
                    }}
                  >
                    <img
                      src={page.previewUrl}
                      alt={`Previa da pagina ${page.pageNumber}`}
                      draggable={false}
                      onDragStart={(event) => event.preventDefault()}
                    />

                    {pageAnnotations.map((annotation) => (
                      <div
                        key={annotation.id}
                        className={
                          annotation.id === selectedId
                            ? 'text-item active'
                            : 'text-item'
                        }
                        style={{
                          left: `${annotation.x * zoom}px`,
                          top: `${annotation.y * zoom}px`,
                          fontSize: `${annotation.fontSize * zoom}px`,
                          color: annotation.color,
                        }}
                        role="button"
                        tabIndex={0}
                        draggable={false}
                        onDragStart={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.stopPropagation()
                          setSelectedId(annotation.id)
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            setSelectedId(annotation.id)
                          }
                        }}
                        onPointerDown={(event) =>
                          handlePointerStart(annotation, page, event)
                        }
                        onPointerMove={(event) =>
                          handlePointerMove(annotation, page, event)
                        }
                        onPointerUp={(event) => handlePointerEnd(annotation, event)}
                        onPointerCancel={(event) =>
                          handlePointerEnd(annotation, event)
                        }
                      >
                        {annotation.text}
                      </div>
                    ))}
                  </div>
                </article>
              )
            })
          )}
        </section>

        <aside className="inspector">
          <div className="panel-block">
            <h2>Insercao</h2>

            <label className="field">
              <span>Pagina alvo</span>
              <select
                value={targetPage}
                onChange={(event) => setTargetPage(Number(event.target.value))}
                disabled={!hasDocument || loading}
              >
                {pages.map((page) => (
                  <option key={page.pageNumber} value={page.pageNumber}>
                    Pagina {page.pageNumber}
                  </option>
                ))}
              </select>
            </label>

            <p className="tip">
              Use "Adicionar texto" para inserir rapido ou ative "Posicionar no
              clique" para escolher o ponto exato na pagina.
            </p>
          </div>

          <div className="panel-block">
            <h2>Texto selecionado</h2>

            {!selectedAnnotation ? (
              <p className="tip">
                Selecione um texto na pagina para editar conteudo, estilo e
                posicao.
              </p>
            ) : (
              <>
                <label className="field">
                  <span>Conteudo</span>
                  <textarea
                    value={selectedAnnotation.text}
                    onChange={(event) =>
                      updateSelectedAnnotation({ text: event.target.value })
                    }
                    rows={4}
                  />
                </label>

                <label className="field">
                  <span>Tamanho da fonte</span>
                  <input
                    type="number"
                    min={8}
                    max={120}
                    value={Math.round(selectedAnnotation.fontSize)}
                    onChange={(event) =>
                      updateSelectedAnnotation({
                        fontSize: clamp(
                          Number(event.target.value) || selectedAnnotation.fontSize,
                          8,
                          120,
                        ),
                      })
                    }
                  />
                </label>

                <label className="field">
                  <span>Cor</span>
                  <input
                    type="color"
                    value={selectedAnnotation.color}
                    onChange={(event) =>
                      updateSelectedAnnotation({ color: event.target.value })
                    }
                  />
                </label>

                <label className="field">
                  <span>Pagina</span>
                  <select
                    value={selectedAnnotation.pageNumber}
                    onChange={(event) =>
                      handleSelectedPageChange(Number(event.target.value))
                    }
                  >
                    {pages.map((page) => (
                      <option key={page.pageNumber} value={page.pageNumber}>
                        Pagina {page.pageNumber}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="field grid-two">
                  <label>
                    <span>X</span>
                    <input
                      type="number"
                      value={Math.round(selectedAnnotation.x)}
                      onChange={(event) =>
                        updateSelectedAnnotation({
                          x: clamp(
                            Number(event.target.value) || 0,
                            0,
                            (selectedPage?.width ?? selectedAnnotation.x + 1) - 10,
                          ),
                        })
                      }
                    />
                  </label>

                  <label>
                    <span>Y</span>
                    <input
                      type="number"
                      value={Math.round(selectedAnnotation.y)}
                      onChange={(event) =>
                        updateSelectedAnnotation({
                          y: clamp(
                            Number(event.target.value) || 0,
                            0,
                            (selectedPage?.height ?? selectedAnnotation.y + 1) - 10,
                          ),
                        })
                      }
                    />
                  </label>
                </div>

                <div className="action-row">
                  <button type="button" className="ghost" onClick={handleDuplicateSelected}>
                    Duplicar
                  </button>
                  <button type="button" className="danger" onClick={handleDeleteSelected}>
                    Remover
                  </button>
                </div>
              </>
            )}
          </div>
        </aside>
      </main>
    </div>
  )
}

export default App
