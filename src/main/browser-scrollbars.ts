// Browser pages live in native views, outside the shell's stylesheet. Apply only scrollbar
// styling so light sites keep their own colours and native form controls.
export const BROWSER_SCROLLBAR_CSS = `
@media (forced-colors: none) {
  :root, body, * {
    scrollbar-color: auto !important;
    scrollbar-width: auto !important;
  }
  ::-webkit-scrollbar {
    width: 12px !important;
    height: 12px !important;
    background: #17181b !important;
  }
  ::-webkit-scrollbar-track, ::-webkit-scrollbar-corner {
    background: #17181b !important;
    border: none !important;
    box-shadow: none !important;
  }
  ::-webkit-scrollbar-thumb {
    background: #55585f !important;
    background-clip: padding-box !important;
    border: 3px solid transparent !important;
    border-radius: 999px !important;
    box-shadow: none !important;
    min-height: 32px !important;
    min-width: 32px !important;
  }
  ::-webkit-scrollbar-thumb:hover { background-color: #70747d !important; }
  ::-webkit-scrollbar-thumb:active { background-color: #898e98 !important; }
  ::-webkit-scrollbar-button { display: none !important; width: 0 !important; height: 0 !important; }
}
`
