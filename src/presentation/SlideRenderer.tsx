import React from 'react';
import {
  computeGroupWeightedTotals,
  DECK_COLORS,
  DECK_META,
  SLIDE_HEIGHT_PX,
  SLIDE_WIDTH_PX,
  type BuildStatus,
  type SlideSpec,
} from './deckData';

function statusTagColors(status: BuildStatus): { bg: string; fg: string; border: string } {
  if (status === 'BUILT') {
    return { bg: DECK_COLORS.tint, fg: DECK_COLORS.darkGreen, border: DECK_COLORS.midGreen };
  }
  if (status === 'IN PROGRESS') {
    return { bg: DECK_COLORS.surface, fg: DECK_COLORS.green, border: DECK_COLORS.green };
  }
  return { bg: DECK_COLORS.yellow, fg: DECK_COLORS.darkGreen, border: DECK_COLORS.darkGreen };
}

function StatusTag({ status }: { status: BuildStatus }) {
  const c = statusTagColors(status);
  return (
    <span
      style={{
        display: 'inline-block',
        backgroundColor: c.bg,
        color: c.fg,
        border: `1px solid ${c.border}`,
        padding: '2px 7px',
        fontSize: 10,
        fontWeight: 700,
        letterSpacing: '0.04em',
        lineHeight: '14px',
        borderRadius: 0,
        whiteSpace: 'nowrap',
      }}
    >
      {status}
    </span>
  );
}

function FigureBar({ num, title, top }: { num: number; title: string; top: number }) {
  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        top,
        width: 1232,
        height: 30,
        backgroundColor: DECK_COLORS.surface,
        display: 'flex',
        alignItems: 'center',
        paddingLeft: 48,
        paddingRight: 16,
        boxSizing: 'border-box',
        borderBottom: `1px solid ${DECK_COLORS.rule}`,
      }}
    >
      <span
        style={{
          fontFamily: "'Figtree', sans-serif",
          fontSize: 12.5,
          fontWeight: 700,
          color: DECK_COLORS.darkGreen,
          marginRight: 12,
        }}
      >
        Figure {num}
      </span>
      <span
        style={{
          fontFamily: "'Figtree', sans-serif",
          fontSize: 12.5,
          fontWeight: 500,
          color: DECK_COLORS.body,
        }}
      >
        {title}
      </span>
    </div>
  );
}

function RunningHeader({ subtitle }: { subtitle: string }) {
  return (
    <>
      <div
        style={{
          position: 'absolute',
          left: 48,
          top: 16,
          fontSize: 9.5,
          fontWeight: 600,
          letterSpacing: '0.1em',
          color: DECK_COLORS.muted,
          textTransform: 'uppercase',
        }}
      >
        {DECK_META.roleLine}
      </div>
      <div
        style={{
          position: 'absolute',
          left: 48,
          top: 33,
          display: 'flex',
          alignItems: 'baseline',
          gap: 10,
        }}
      >
        <span style={{ fontSize: 12.5, fontWeight: 700, color: DECK_COLORS.darkGreen }}>
          {DECK_META.brandLine}
        </span>
        <span style={{ fontSize: 12.5, fontWeight: 400, color: DECK_COLORS.muted }}>·</span>
        <span style={{ fontSize: 12.5, fontWeight: 500, color: DECK_COLORS.body }}>
          {subtitle}
        </span>
      </div>
      <div
        style={{
          position: 'absolute',
          right: 48,
          top: 33,
          fontSize: 11,
          fontWeight: 500,
          color: DECK_COLORS.muted,
        }}
      >
        {DECK_META.dateLabel}
      </div>
      <div
        style={{
          position: 'absolute',
          left: 48,
          top: 60,
          width: 1184,
          height: 1,
          backgroundColor: DECK_COLORS.rule,
        }}
      />
    </>
  );
}

function SlideFooter({ slideNumber, sourceNote }: { slideNumber: number; sourceNote?: string }) {
  return (
    <>
      {sourceNote && (
        <div
          style={{
            position: 'absolute',
            left: 48,
            top: 649,
            width: 1184,
            fontSize: 10.5,
            fontWeight: 400,
            color: DECK_COLORS.muted,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {sourceNote}
        </div>
      )}
      <div
        style={{
          position: 'absolute',
          left: 48,
          top: 672,
          width: 1184,
          height: 1,
          backgroundColor: DECK_COLORS.rule,
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: 48,
          top: 682,
          fontSize: 10,
          color: DECK_COLORS.muted,
        }}
      >
        {DECK_META.copyright}
      </div>
      <div
        style={{
          position: 'absolute',
          right: 48,
          top: 681,
          fontSize: 11,
          fontWeight: 700,
          color: DECK_COLORS.darkGreen,
        }}
      >
        {slideNumber}
      </div>
    </>
  );
}

function YellowTag({ text, top, left = 48 }: { text: string; top: number; left?: number }) {
  return (
    <div
      style={{
        position: 'absolute',
        left,
        top,
        backgroundColor: DECK_COLORS.yellow,
        color: DECK_COLORS.darkGreen,
        padding: '4px 10px',
        fontSize: 10.5,
        fontWeight: 700,
        letterSpacing: '0.04em',
        lineHeight: '15px',
        borderRadius: 0,
      }}
    >
      {text}
    </div>
  );
}

export function SlideRenderer({ slide }: { slide: SlideSpec }) {
  const baseStyle: React.CSSProperties = {
    width: SLIDE_WIDTH_PX,
    height: SLIDE_HEIGHT_PX,
    backgroundColor: DECK_COLORS.bg,
    color: DECK_COLORS.body,
    fontFamily: "'Figtree', sans-serif",
    position: 'relative',
    overflow: 'hidden',
    textAlign: 'left',
    boxSizing: 'border-box',
    userSelect: 'text',
  };

  if (slide.layout === 'cover') {
    return (
      <div style={baseStyle}>
        {/* Asymmetric geometric radial rings & quarter-circle bands on right side */}
        <svg
          width={SLIDE_WIDTH_PX}
          height={SLIDE_HEIGHT_PX}
          viewBox="0 0 1280 720"
          style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
          aria-hidden="true"
        >
          <circle cx={1280} cy={300} r={540} fill={DECK_COLORS.tint} />
          <circle cx={1280} cy={300} r={415} fill={DECK_COLORS.brightGreen} />
          <circle cx={1280} cy={300} r={290} fill={DECK_COLORS.midGreen} />
          <circle cx={1280} cy={300} r={170} fill={DECK_COLORS.green} />
          <rect x={0} y={0} width={1280} height={8} fill={DECK_COLORS.darkGreen} />
          <rect x={48} y={672} width={1184} height={1} fill={DECK_COLORS.rule} />
        </svg>

        <div
          style={{
            position: 'absolute',
            left: 48,
            top: 84,
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: '0.12em',
            color: DECK_COLORS.green,
          }}
        >
          {slide.kicker}
        </div>

        <h1
          style={{
            position: 'absolute',
            left: 48,
            top: 128,
            width: 680,
            margin: 0,
            fontSize: 38,
            fontWeight: 700,
            lineHeight: '46px',
            color: DECK_COLORS.darkGreen,
            fontFamily: "'Figtree', sans-serif",
          }}
        >
          {slide.title}
        </h1>

        <p
          style={{
            position: 'absolute',
            left: 48,
            top: 294,
            width: 640,
            margin: 0,
            fontSize: 15,
            fontWeight: 400,
            lineHeight: '23px',
            color: DECK_COLORS.body,
          }}
        >
          {slide.subtitle}
        </p>

        <YellowTag text={slide.takeawayTag} top={392} left={48} />

        <div
          style={{
            position: 'absolute',
            left: 48,
            top: 468,
            width: 640,
            borderTop: `1px solid ${DECK_COLORS.rule}`,
            paddingTop: 18,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {slide.metadata.map((m) => (
            <div key={m.label} style={{ display: 'flex', fontSize: 13, lineHeight: '18px' }}>
              <span style={{ width: 150, fontWeight: 700, color: DECK_COLORS.darkGreen, flexShrink: 0 }}>
                {m.label}
              </span>
              <span style={{ color: DECK_COLORS.body }}>{m.value}</span>
            </div>
          ))}
        </div>

        <div style={{ position: 'absolute', left: 48, top: 682, fontSize: 10, color: DECK_COLORS.muted }}>
          {DECK_META.copyright}
        </div>
        <div
          style={{
            position: 'absolute',
            right: 48,
            top: 681,
            fontSize: 11,
            fontWeight: 700,
            color: DECK_COLORS.darkGreen,
          }}
        >
          {slide.number}
        </div>
      </div>
    );
  }

  if (slide.layout === 'executive_takeaways') {
    return (
      <div style={baseStyle}>
        <RunningHeader subtitle={slide.headerSubtitle} />
        <h1
          style={{
            position: 'absolute',
            left: 48,
            top: 72,
            margin: 0,
            fontSize: 24,
            fontWeight: 600,
            color: DECK_COLORS.green,
          }}
        >
          {slide.title}
        </h1>

        <div
          style={{
            position: 'absolute',
            left: 48,
            top: 114,
            width: 1184,
            borderTop: `2px solid ${DECK_COLORS.green}`,
            borderBottom: `1px solid ${DECK_COLORS.rule}`,
            padding: '10px 0',
          }}
        >
          <div
            style={{
              fontFamily: "'Newsreader', Georgia, serif",
              fontSize: 22,
              fontWeight: 400,
              fontStyle: 'italic',
              lineHeight: '29px',
              color: DECK_COLORS.darkGreen,
            }}
          >
            {slide.quote}
          </div>
          <div style={{ fontSize: 11, fontWeight: 600, color: DECK_COLORS.muted, marginTop: 4 }}>
            {slide.quoteAttribution}
          </div>
        </div>

        <YellowTag text={slide.takeawayTag} top={214} left={48} />

        <FigureBar num={slide.figureNumber} title={slide.figureTitle} top={252} />

        <div
          style={{
            position: 'absolute',
            left: 48,
            top: 296,
            width: 1184,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 18,
          }}
        >
          {slide.cards.map((card) => (
            <div
              key={card.title}
              style={{
                border: `1px solid ${DECK_COLORS.rule}`,
                borderTop: `3px solid ${DECK_COLORS.green}`,
                padding: '14px 16px',
                backgroundColor: DECK_COLORS.bg,
                minHeight: 146,
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: DECK_COLORS.darkGreen, marginBottom: 6 }}>
                  {card.title}
                </div>
                <div style={{ fontSize: 13, lineHeight: '19px', color: DECK_COLORS.body }}>
                  {card.body}
                </div>
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: DECK_COLORS.green,
                  borderTop: `1px solid ${DECK_COLORS.surface}`,
                  paddingTop: 7,
                  marginTop: 8,
                }}
              >
                {card.statusNote}
              </div>
            </div>
          ))}
        </div>

        <SlideFooter slideNumber={slide.number} sourceNote={slide.sourceNote} />
      </div>
    );
  }

  if (slide.layout === 'table_slide') {
    const hasTag = Boolean(slide.takeawayTag);
    const hasLead = Boolean(slide.leadParagraph);
    const figTop = hasTag && hasLead ? 174 : hasTag || hasLead ? 150 : 118;
    const tableTop = figTop + 38;
    const isDense = slide.rows.length >= 8;
    const cellPad = isDense ? '5px 10px' : '8px 10px';
    const fontSz = isDense ? 12 : 12.8;

    return (
      <div style={baseStyle}>
        <RunningHeader subtitle={slide.headerSubtitle} />
        <h1
          style={{
            position: 'absolute',
            left: 48,
            top: 72,
            margin: 0,
            fontSize: 24,
            fontWeight: 600,
            color: DECK_COLORS.green,
          }}
        >
          {slide.title}
        </h1>

        {hasLead && (
          <div
            style={{
              position: 'absolute',
              left: 48,
              top: 110,
              width: 1184,
              fontSize: 13,
              lineHeight: '18px',
              color: DECK_COLORS.body,
            }}
          >
            {slide.leadParagraph}
          </div>
        )}

        {hasTag && slide.takeawayTag && (
          <YellowTag text={slide.takeawayTag} top={hasLead ? 142 : 114} left={48} />
        )}

        <FigureBar num={slide.figureNumber} title={slide.figureTitle} top={figTop} />

        <div
          style={{
            position: 'absolute',
            left: 48,
            top: tableTop,
            width: 1184,
          }}
        >
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              tableLayout: 'fixed',
              fontSize: fontSz,
              lineHeight: '17px',
            }}
          >
            <thead>
              <tr>
                {slide.columns.map((col) => (
                  <th
                    key={col.header}
                    style={{
                      width: col.widthPx,
                      backgroundColor: DECK_COLORS.darkGreen,
                      color: DECK_COLORS.white,
                      fontWeight: 700,
                      fontSize: 12,
                      padding: '8px 10px',
                      textAlign: col.align ?? 'left',
                      border: `1px solid ${DECK_COLORS.darkGreen}`,
                    }}
                  >
                    {col.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {slide.rows.map((row, rIdx) => {
                const bg = rIdx % 2 === 1 ? DECK_COLORS.surface : DECK_COLORS.white;
                return (
                  <tr key={rIdx} style={{ backgroundColor: bg }}>
                    {row.cells.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        style={{
                          padding: cellPad,
                          border: `1px solid ${DECK_COLORS.rule}`,
                          textAlign: slide.columns[cIdx]?.align ?? 'left',
                          fontWeight: cIdx === 0 || row.boldRow ? 700 : 400,
                          color: cIdx === 0 ? DECK_COLORS.darkGreen : DECK_COLORS.body,
                          verticalAlign: 'middle',
                        }}
                      >
                        {cell}
                      </td>
                    ))}
                    {row.highlightLastStatus && (
                      <td
                        style={{
                          padding: cellPad,
                          border: `1px solid ${DECK_COLORS.rule}`,
                          textAlign: 'center',
                          verticalAlign: 'middle',
                        }}
                      >
                        <StatusTag status={row.highlightLastStatus} />
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>

          {slide.calloutColumns && slide.calloutColumns.length > 0 && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 16,
                marginTop: 12,
              }}
            >
              {slide.calloutColumns.map((c) => (
                <div
                  key={c.heading}
                  style={{
                    borderLeft: `3px solid ${DECK_COLORS.green}`,
                    backgroundColor: DECK_COLORS.surface,
                    padding: '9px 12px',
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: DECK_COLORS.darkGreen, marginBottom: 3 }}>
                    {c.heading}
                  </div>
                  <div style={{ fontSize: 12, lineHeight: '17px', color: DECK_COLORS.body }}>{c.text}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        <SlideFooter slideNumber={slide.number} sourceNote={slide.sourceNote} />
      </div>
    );
  }

  if (slide.layout === 'module_profile') {
    return (
      <div style={baseStyle}>
        <RunningHeader subtitle={slide.headerSubtitle} />
        <h1
          style={{
            position: 'absolute',
            left: 48,
            top: 72,
            margin: 0,
            fontSize: 24,
            fontWeight: 600,
            color: DECK_COLORS.green,
          }}
        >
          {slide.title}
        </h1>
        <div style={{ position: 'absolute', right: 48, top: 76 }}>
          <StatusTag status={slide.primaryStatus} />
        </div>

        <YellowTag text={slide.takeawayTag} top={112} left={48} />

        {/* Scope metadata strip */}
        <div
          style={{
            position: 'absolute',
            left: 48,
            top: 146,
            width: 1184,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr 1fr',
            borderTop: `1px solid ${DECK_COLORS.rule}`,
            borderBottom: `1px solid ${DECK_COLORS.rule}`,
            padding: '7px 0',
            gap: 14,
          }}
        >
          {slide.scopeMeta.map((m) => (
            <div key={m.label} style={{ fontSize: 11.5, lineHeight: '16px' }}>
              <span style={{ fontWeight: 700, color: DECK_COLORS.darkGreen }}>{m.label}: </span>
              <span style={{ color: DECK_COLORS.body }}>{m.value}</span>
            </div>
          ))}
        </div>

        <FigureBar num={slide.figureNumber} title={slide.figureTitle} top={186} />

        {/* Three equal columns */}
        <div
          style={{
            position: 'absolute',
            left: 48,
            top: 228,
            width: 1184,
            height: 356,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr 1fr',
            gap: 18,
          }}
        >
          {slide.columns.map((col) => {
            const topColor =
              col.accent === 'green'
                ? DECK_COLORS.green
                : col.accent === 'mid'
                  ? DECK_COLORS.midGreen
                  : col.accent === 'yellow'
                    ? DECK_COLORS.darkGreen
                    : DECK_COLORS.muted;
            return (
              <div
                key={col.heading}
                style={{
                  border: `1px solid ${DECK_COLORS.rule}`,
                  borderTop: `4px solid ${topColor}`,
                  padding: '12px 14px',
                  backgroundColor: col.accent === 'yellow' ? '#fbfcfa' : DECK_COLORS.bg,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 11,
                }}
              >
                <div
                  style={{
                    fontSize: 14.5,
                    fontWeight: 700,
                    color: DECK_COLORS.darkGreen,
                    borderBottom: `1px solid ${DECK_COLORS.rule}`,
                    paddingBottom: 6,
                  }}
                >
                  {col.heading}
                </div>
                {col.items.map((item) => (
                  <div key={item.lead} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 12.8, fontWeight: 700, color: DECK_COLORS.green }}>
                        {item.lead}
                      </span>
                      {item.status && <StatusTag status={item.status} />}
                    </div>
                    <div style={{ fontSize: 12.2, lineHeight: '17px', color: DECK_COLORS.body }}>
                      {item.text}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>

        <div
          style={{
            position: 'absolute',
            left: 48,
            top: 596,
            width: 1184,
            backgroundColor: DECK_COLORS.surface,
            borderLeft: `4px solid ${DECK_COLORS.green}`,
            padding: '8px 12px',
            fontSize: 12.2,
            lineHeight: '17px',
            color: DECK_COLORS.darkGreen,
          }}
        >
          {slide.bottomNote}
        </div>

        <SlideFooter slideNumber={slide.number} sourceNote={slide.sourceNote} />
      </div>
    );
  }

  if (slide.layout === 'architecture_blocks') {
    return (
      <div style={baseStyle}>
        <RunningHeader subtitle={slide.headerSubtitle} />
        <h1
          style={{
            position: 'absolute',
            left: 48,
            top: 72,
            margin: 0,
            fontSize: 24,
            fontWeight: 600,
            color: DECK_COLORS.green,
          }}
        >
          {slide.title}
        </h1>
        <YellowTag text={slide.takeawayTag} top={112} left={48} />
        <FigureBar num={slide.figureNumber} title={slide.figureTitle} top={148} />

        {/* Left 3 architectural tiers */}
        <div
          style={{
            position: 'absolute',
            left: 48,
            top: 190,
            width: 760,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          {slide.tiers.map((tier, tIdx) => (
            <div key={tier.tierTitle} style={{ position: 'relative' }}>
              <div
                style={{
                  border: `1px solid ${DECK_COLORS.rule}`,
                  borderLeft: `4px solid ${DECK_COLORS.green}`,
                  backgroundColor: DECK_COLORS.surface,
                  padding: '10px 12px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <div>
                    <span style={{ fontSize: 13.5, fontWeight: 700, color: DECK_COLORS.darkGreen }}>
                      {tier.tierTitle}
                    </span>
                    <span style={{ fontSize: 11.5, color: DECK_COLORS.muted, marginLeft: 10 }}>
                      {tier.tierSub}
                    </span>
                  </div>
                  <StatusTag status={tier.status} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                  {tier.nodes.map((n) => (
                    <div
                      key={n.title}
                      style={{
                        backgroundColor: DECK_COLORS.white,
                        border: `1px solid ${DECK_COLORS.rule}`,
                        padding: '8px 10px',
                      }}
                    >
                      <div style={{ fontSize: 12, fontWeight: 700, color: DECK_COLORS.green, marginBottom: 3 }}>
                        {n.title}
                      </div>
                      <div style={{ fontSize: 11.5, lineHeight: '15.5px', color: DECK_COLORS.body }}>
                        {n.detail}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              {tIdx < slide.tiers.length - 1 && (
                <div
                  style={{
                    textAlign: 'center',
                    fontSize: 11,
                    fontWeight: 700,
                    color: DECK_COLORS.green,
                    lineHeight: '14px',
                    marginTop: 2,
                  }}
                >
                  ▼  ▲
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Right capacity & scaling strategy panel */}
        <div
          style={{
            position: 'absolute',
            left: 830,
            top: 190,
            width: 402,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {slide.capacityCallouts.map((c) => (
            <div
              key={c.heading}
              style={{
                border: `1px solid ${DECK_COLORS.rule}`,
                borderTop: `3px solid ${DECK_COLORS.darkGreen}`,
                backgroundColor: DECK_COLORS.white,
                padding: '11px 13px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: DECK_COLORS.darkGreen }}>{c.heading}</span>
                <StatusTag status={c.status} />
              </div>
              <div style={{ fontSize: 12, lineHeight: '17px', color: DECK_COLORS.body }}>{c.detail}</div>
            </div>
          ))}
        </div>

        <SlideFooter slideNumber={slide.number} sourceNote={slide.sourceNote} />
      </div>
    );
  }

  if (slide.layout === 'flow_diagram') {
    const stepTopAccent = (accent?: string) => {
      if (accent === 'dark') return DECK_COLORS.darkGreen;
      if (accent === 'mid') return DECK_COLORS.midGreen;
      if (accent === 'muted') return DECK_COLORS.muted;
      return DECK_COLORS.green;
    };

    return (
      <div style={baseStyle}>
        <RunningHeader subtitle={slide.headerSubtitle} />
        <h1
          style={{
            position: 'absolute',
            left: 48,
            top: 72,
            margin: 0,
            fontSize: 24,
            fontWeight: 600,
            color: DECK_COLORS.green,
          }}
        >
          {slide.title}
        </h1>
        <YellowTag text={slide.takeawayTag} top={112} left={48} />
        <FigureBar num={slide.figureNumber} title={slide.figureTitle} top={148} />

        {/* Primary Horizontal Flow */}
        <div style={{ position: 'absolute', left: 48, top: 188, width: 1184 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: DECK_COLORS.darkGreen, marginBottom: 8 }}>
            {slide.primaryFlowTitle}
          </div>
          <div style={{ display: 'flex', alignItems: 'stretch', gap: 0 }}>
            {slide.primarySteps.map((st, idx) => (
              <React.Fragment key={st.number}>
                <div
                  style={{
                    flex: 1,
                    border: `1px solid ${DECK_COLORS.rule}`,
                    borderTop: `4px solid ${stepTopAccent(st.accent)}`,
                    backgroundColor: DECK_COLORS.white,
                    padding: '10px 10px',
                    minHeight: 146,
                    boxSizing: 'border-box',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: DECK_COLORS.white,
                          backgroundColor: stepTopAccent(st.accent),
                          padding: '1px 6px',
                        }}
                      >
                        {st.number}
                      </span>
                      {st.tag && <StatusTag status={st.tag} />}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: DECK_COLORS.darkGreen, marginBottom: 4 }}>
                      {st.title}
                    </div>
                    <div style={{ fontSize: 11.8, lineHeight: '16.5px', color: DECK_COLORS.body }}>{st.detail}</div>
                  </div>
                </div>
                {idx < slide.primarySteps.length - 1 && (
                  <div
                    style={{
                      width: 22,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 700,
                      fontSize: 15,
                      color: DECK_COLORS.green,
                      flexShrink: 0,
                    }}
                  >
                    →
                  </div>
                )}
              </React.Fragment>
            ))}
          </div>
        </div>

        {/* Secondary Horizontal Flow */}
        <div style={{ position: 'absolute', left: 48, top: 374, width: 1184 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: DECK_COLORS.darkGreen, marginBottom: 8 }}>
            {slide.secondaryFlowTitle}
          </div>
          <div style={{ display: 'flex', alignItems: 'stretch', gap: 0 }}>
            {slide.secondarySteps.map((st, idx) => (
              <React.Fragment key={st.number}>
                <div
                  style={{
                    flex: 1,
                    border: `1px solid ${DECK_COLORS.rule}`,
                    borderTop: `4px solid ${stepTopAccent(st.accent)}`,
                    backgroundColor: DECK_COLORS.surface,
                    padding: '10px 12px',
                    minHeight: 116,
                    boxSizing: 'border-box',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: DECK_COLORS.white,
                        backgroundColor: stepTopAccent(st.accent),
                        padding: '1px 6px',
                      }}
                    >
                      {st.number}
                    </span>
                    {st.tag && <StatusTag status={st.tag} />}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: DECK_COLORS.darkGreen, marginBottom: 3 }}>
                    {st.title}
                  </div>
                  <div style={{ fontSize: 12, lineHeight: '16.5px', color: DECK_COLORS.body }}>{st.detail}</div>
                </div>
                {idx < slide.secondarySteps.length - 1 && (
                  <div
                    style={{
                      width: 22,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 700,
                      fontSize: 15,
                      color: DECK_COLORS.green,
                      flexShrink: 0,
                    }}
                  >
                    →
                  </div>
                )}
              </React.Fragment>
            ))}
          </div>
        </div>

        {/* Exception / Guardrail Box */}
        <div
          style={{
            position: 'absolute',
            left: 48,
            top: 534,
            width: 1184,
            border: `1px solid ${DECK_COLORS.green}`,
            borderLeft: `5px solid ${DECK_COLORS.darkGreen}`,
            backgroundColor: DECK_COLORS.tint,
            padding: '10px 14px',
            boxSizing: 'border-box',
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 700, color: DECK_COLORS.darkGreen, marginBottom: 3 }}>
            {slide.exceptionBox.heading}
          </div>
          <div style={{ fontSize: 12.2, lineHeight: '17px', color: DECK_COLORS.body }}>{slide.exceptionBox.text}</div>
        </div>

        <SlideFooter slideNumber={slide.number} sourceNote={slide.sourceNote} />
      </div>
    );
  }

  if (slide.layout === 'wave_chart') {
    // Plot coordinates inside an SVG 760x454 box (top-left of SVG placed at x=48, y=184)
    const plotW = 750;
    const plotH = 446;
    const padL = 62;
    const padR = 24;
    const padT = 22;
    const padB = 46;
    const innerW = plotW - padL - padR;
    const innerH = plotH - padT - padB;
    const originX = padL;
    const originY = padT + innerH;
    const trX = padL + innerW;
    const trY = padT;

    const toPxX = (score: number) => originX + (score / 5) * innerW;
    const toPxY = (score: number) => originY - (score / 5) * innerH;

    return (
      <div style={baseStyle}>
        <RunningHeader subtitle={slide.headerSubtitle} />
        <h1
          style={{
            position: 'absolute',
            left: 48,
            top: 72,
            margin: 0,
            fontSize: 24,
            fontWeight: 600,
            color: DECK_COLORS.green,
          }}
        >
          {slide.title}
        </h1>
        <YellowTag text={slide.takeawayTag} top={112} left={48} />
        <FigureBar num={slide.figureNumber} title={slide.figureTitle} top={148} />

        {/* Wave Chart SVG */}
        <svg
          width={plotW}
          height={plotH}
          viewBox={`0 0 ${plotW} ${plotH}`}
          style={{ position: 'absolute', left: 48, top: 186 }}
        >
          <defs>
            <clipPath id="wave-plot-clip">
              <rect x={originX} y={trY} width={innerW} height={innerH} />
            </clipPath>
          </defs>

          {/* Curved concentric bands centered at top-right (Leaders corner) */}
          <g clipPath="url(#wave-plot-clip)">
            <rect x={originX} y={trY} width={innerW} height={innerH} fill={DECK_COLORS.waveZone1} />
            <circle cx={trX} cy={trY} r={540} fill={DECK_COLORS.waveZone2} />
            <circle cx={trX} cy={trY} r={395} fill={DECK_COLORS.waveZone3} />
            <circle cx={trX} cy={trY} r={240} fill={DECK_COLORS.waveZone4} />

            {/* White curved band arcs */}
            <circle cx={trX} cy={trY} r={540} fill="none" stroke="#ffffff" strokeWidth={2.5} />
            <circle cx={trX} cy={trY} r={395} fill="none" stroke="#ffffff" strokeWidth={2.5} />
            <circle cx={trX} cy={trY} r={240} fill="none" stroke="#ffffff" strokeWidth={2.5} />

            {/* Subtle grid ticks */}
            {[1, 2, 3, 4].map((v) => (
              <g key={v}>
                <line
                  x1={toPxX(v)}
                  y1={trY}
                  x2={toPxX(v)}
                  y2={originY}
                  stroke={DECK_COLORS.rule}
                  strokeWidth={0.75}
                  strokeDasharray="3 3"
                />
                <line
                  x1={originX}
                  y1={toPxY(v)}
                  x2={trX}
                  y2={toPxY(v)}
                  stroke={DECK_COLORS.rule}
                  strokeWidth={0.75}
                  strokeDasharray="3 3"
                />
              </g>
            ))}

            {/* Band labels */}
            <text x={originX + 16} y={originY - 16} fontSize={11} fontWeight={700} fill={DECK_COLORS.muted}>
              CHALLENGERS
            </text>
            <text x={originX + 185} y={trY + 26} fontSize={11} fontWeight={700} fill={DECK_COLORS.green}>
              CONTENDERS
            </text>
            <text x={originX + 345} y={trY + 26} fontSize={11} fontWeight={700} fill={DECK_COLORS.darkGreen}>
              STRONG PERFORMERS
            </text>
            <text x={trX - 78} y={trY + 26} fontSize={11} fontWeight={700} fill={DECK_COLORS.darkGreen}>
              LEADERS
            </text>
          </g>

          {/* Axes */}
          <rect
            x={originX}
            y={trY}
            width={innerW}
            height={innerH}
            fill="none"
            stroke={DECK_COLORS.darkGreen}
            strokeWidth={1.25}
          />

          {[0, 1, 2, 3, 4, 5].map((tick) => (
            <g key={tick}>
              <text
                x={toPxX(tick)}
                y={originY + 16}
                textAnchor="middle"
                fontSize={10.5}
                fill={DECK_COLORS.muted}
              >
                {tick}
              </text>
              <text
                x={originX - 10}
                y={toPxY(tick) + 4}
                textAnchor="end"
                fontSize={10.5}
                fill={DECK_COLORS.muted}
              >
                {tick}
              </text>
            </g>
          ))}

          <text
            x={originX + innerW / 2}
            y={plotH - 8}
            textAnchor="middle"
            fontSize={12}
            fontWeight={700}
            fill={DECK_COLORS.darkGreen}
          >
            {slide.xAxisLabel}
          </text>
          <text
            x={16}
            y={trY + innerH / 2}
            textAnchor="middle"
            fontSize={12}
            fontWeight={700}
            fill={DECK_COLORS.darkGreen}
            transform={`rotate(-90 16 ${trY + innerH / 2})`}
          >
            {slide.yAxisLabel}
          </text>

          {/* Data Bubbles */}
          {slide.options.map((opt) => {
            const cx = toPxX(opt.strategyScore);
            const cy = toPxY(opt.currentOfferingScore);
            const r = 10 + opt.deploymentCoverageScore * 4.2;
            const fill = opt.isYellowHighlight
              ? DECK_COLORS.yellow
              : opt.status === 'BUILT'
                ? opt.id === 'mobile'
                  ? DECK_COLORS.green
                  : DECK_COLORS.midGreen
                : DECK_COLORS.surface;
            const stroke = opt.isYellowHighlight || opt.status === 'PLANNED' ? DECK_COLORS.darkGreen : DECK_COLORS.white;

            const labelDx = opt.id === 'ai_cctv' ? -10 : opt.id === 'mobile' ? -12 : 0;
            const anchor = opt.id === 'ai_cctv' || opt.id === 'mobile' ? 'end' : 'middle';
            const labelY =
              opt.id === 'mobile'
                ? cy - r - 8
                : opt.id === 'ai_cctv'
                  ? cy + r + 15
                  : cy - r - 8;

            return (
              <g key={opt.id}>
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={2}
                />
                <text
                  x={cx + labelDx}
                  y={labelY}
                  textAnchor={anchor}
                  fontSize={11.5}
                  fontWeight={700}
                  fill={DECK_COLORS.darkGreen}
                >
                  {opt.label} ({opt.status})
                </text>
                <text
                  x={cx}
                  y={cy + 3.5}
                  textAnchor="middle"
                  fontSize={9.5}
                  fontWeight={700}
                  fill={opt.id === 'mobile' ? DECK_COLORS.white : DECK_COLORS.darkGreen}
                >
                  {opt.deploymentCoverageScore.toFixed(1)}
                </text>
              </g>
            );
          })}
        </svg>

        {/* Right Side Legend & Explanation Panel */}
        <div
          style={{
            position: 'absolute',
            left: 822,
            top: 192,
            width: 410,
            display: 'flex',
            flexDirection: 'column',
            gap: 11,
          }}
        >
          <div
            style={{
              backgroundColor: DECK_COLORS.surface,
              borderLeft: `4px solid ${DECK_COLORS.darkGreen}`,
              padding: '8px 12px',
              fontSize: 11.5,
              fontWeight: 700,
              color: DECK_COLORS.darkGreen,
            }}
          >
            {slide.disclaimerLabel}
          </div>

          <div
            style={{
              border: `1px solid ${DECK_COLORS.rule}`,
              padding: '10px 12px',
              backgroundColor: DECK_COLORS.white,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ fontSize: 12.5, fontWeight: 700, color: DECK_COLORS.darkGreen }}>
              Bubble Legend (Radius = Deployment Coverage)
            </div>
            <div style={{ fontSize: 11.5, color: DECK_COLORS.body }}>
              ● Dark / Medium Green = BUILT Production Channel
            </div>
            <div style={{ fontSize: 11.5, color: DECK_COLORS.body }}>
              ● Yellow Highlight = AI CCTV Gate Sync (PLANNED)
            </div>
            <div style={{ fontSize: 11.5, color: DECK_COLORS.body }}>
              ○ Light Grey = Biometric Terminal Connector (PLANNED)
            </div>
          </div>

          {slide.rightPanelNotes.map((n) => (
            <div
              key={n.heading}
              style={{
                border: `1px solid ${DECK_COLORS.rule}`,
                borderTop: `3px solid ${DECK_COLORS.green}`,
                padding: '9px 12px',
                backgroundColor: DECK_COLORS.white,
              }}
            >
              <div style={{ fontSize: 12.5, fontWeight: 700, color: DECK_COLORS.darkGreen, marginBottom: 3 }}>
                {n.heading}
              </div>
              <div style={{ fontSize: 11.8, lineHeight: '16.5px', color: DECK_COLORS.body }}>{n.body}</div>
            </div>
          ))}
        </div>

        <SlideFooter slideNumber={slide.number} sourceNote={slide.sourceNote} />
      </div>
    );
  }

  // SLIDE 18 — SCORECARD WITH 45° ROTATED SEPARATE OPTION TEXT BOXES
  if (slide.layout === 'scorecard') {
    const colCriterionW = 426;
    const colWeightW = 98;
    const colOptW = 132;
    const startTableX = 48;

    return (
      <div style={baseStyle}>
        <RunningHeader subtitle={slide.headerSubtitle} />
        <h1
          style={{
            position: 'absolute',
            left: 48,
            top: 72,
            margin: 0,
            fontSize: 24,
            fontWeight: 600,
            color: DECK_COLORS.green,
          }}
        >
          {slide.title}
        </h1>
        <FigureBar num={slide.figureNumber} title={slide.figureTitle} top={116} />

        {/* Separate 45° rotated option text boxes */}
        <div style={{ position: 'absolute', left: startTableX, top: 152, width: 1184, height: 102 }}>
          <div
            style={{
              position: 'absolute',
              left: 0,
              bottom: 6,
              width: colCriterionW,
              fontSize: 12,
              fontWeight: 700,
              color: DECK_COLORS.darkGreen,
            }}
          >
            Evaluation Criterion & Category
          </div>
          <div
            style={{
              position: 'absolute',
              left: colCriterionW,
              bottom: 6,
              width: colWeightW,
              textAlign: 'center',
              fontSize: 12,
              fontWeight: 700,
              color: DECK_COLORS.darkGreen,
            }}
          >
            Weighting
          </div>
          {slide.optionHeaders.map((opt, idx) => {
            const centerX = startTableX - 48 + colCriterionW + colWeightW + idx * colOptW + colOptW / 2;
            return (
              <div
                key={opt.label}
                style={{
                  position: 'absolute',
                  left: centerX - 10,
                  bottom: 14,
                  width: 155,
                  transform: 'rotate(-45deg)',
                  transformOrigin: 'bottom left',
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: opt.label.includes('AI CCTV') ? DECK_COLORS.green : DECK_COLORS.darkGreen,
                  whiteSpace: 'nowrap',
                }}
              >
                {opt.label} ({opt.status})
              </div>
            );
          })}
        </div>

        {/* Scorecard Table */}
        <div style={{ position: 'absolute', left: startTableX, top: 254, width: 1184 }}>
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              tableLayout: 'fixed',
              fontSize: 12,
              lineHeight: '16px',
            }}
          >
            <tbody>
              {slide.groups.map((grp) => {
                const totals = computeGroupWeightedTotals(grp);
                const maxTotal = Math.max(...totals);
                return (
                  <React.Fragment key={grp.name}>
                    <tr style={{ backgroundColor: DECK_COLORS.tint }}>
                      <td
                        style={{
                          width: colCriterionW,
                          padding: '6px 10px',
                          border: `1px solid ${DECK_COLORS.rule}`,
                          fontWeight: 700,
                          color: DECK_COLORS.darkGreen,
                        }}
                      >
                        {grp.name}
                      </td>
                      <td
                        style={{
                          width: colWeightW,
                          padding: '6px 10px',
                          border: `1px solid ${DECK_COLORS.rule}`,
                          textAlign: 'center',
                          fontWeight: 700,
                          color: DECK_COLORS.darkGreen,
                        }}
                      >
                        {grp.categoryWeightLabel}
                      </td>
                      {totals.map((tot, idx) => (
                        <td
                          key={idx}
                          style={{
                            width: colOptW,
                            padding: '6px 10px',
                            border: `1px solid ${DECK_COLORS.rule}`,
                            textAlign: 'center',
                            fontWeight: 700,
                            color: tot === maxTotal ? DECK_COLORS.green : DECK_COLORS.darkGreen,
                          }}
                        >
                          {tot.toFixed(2)}
                        </td>
                      ))}
                    </tr>
                    {grp.rows.map((row) => {
                      const maxVal = Math.max(...row.scores);
                      return (
                        <tr key={row.criterion} style={{ backgroundColor: DECK_COLORS.surface }}>
                          <td
                            style={{
                              padding: '5.5px 10px 5.5px 22px',
                              border: `1px solid ${DECK_COLORS.rule}`,
                              color: DECK_COLORS.body,
                            }}
                          >
                            {row.criterion}
                          </td>
                          <td
                            style={{
                              padding: '5.5px 10px',
                              border: `1px solid ${DECK_COLORS.rule}`,
                              textAlign: 'center',
                              color: DECK_COLORS.muted,
                            }}
                          >
                            {Math.round(row.weight * 100)}%
                          </td>
                          {row.scores.map((sc, sIdx) => {
                            const isBest = sc === maxVal;
                            return (
                              <td
                                key={sIdx}
                                style={{
                                  padding: '5.5px 10px',
                                  border: `1px solid ${DECK_COLORS.rule}`,
                                  textAlign: 'center',
                                  fontWeight: isBest ? 700 : 400,
                                  color: isBest ? DECK_COLORS.green : DECK_COLORS.body,
                                }}
                              >
                                {sc.toFixed(1)}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>

          <div
            style={{
              marginTop: 10,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 11.5,
              color: DECK_COLORS.darkGreen,
              fontWeight: 600,
            }}
          >
            <span>{slide.scaleNote}</span>
            <span style={{ color: DECK_COLORS.muted, fontWeight: 500 }}>{slide.disclaimerLabel}</span>
          </div>
        </div>

        <SlideFooter slideNumber={slide.number} sourceNote={slide.sourceNote} />
      </div>
    );
  }

  return null;
}
