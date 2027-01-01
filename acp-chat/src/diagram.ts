import mermaid from 'mermaid';

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  htmlLabels: false,
  theme: 'neutral',
  fontFamily: 'system-ui, sans-serif',
  suppressErrorRendering: true,
  maxTextSize: 50000,
  maxEdges: 500,
  secure: [
    'securityLevel',
    'secure',
    'startOnLoad',
    'themeCSS',
    'htmlLabels',
    'fontFamily',
    'suppressErrorRendering',
    'maxTextSize',
    'maxEdges',
  ],
});
let id = 0;
export async function renderDiagram(source: string) {
  const container = document.createElement('div');
  container.style.cssText = 'position:absolute;left:-100000px;top:0;visibility:hidden';
  document.body.append(container);
  try {
    const { svg } = await mermaid.render('acp-diagram-' + ++id, source, container);
    // Display as an image. The SVG never becomes interactive in the conversation.
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  } finally {
    container.remove();
  }
}
