import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatYouTubeDocument,
  parseTimedtextXml,
  parseWebVtt,
  parseWireMagicCaptions,
  youtubeVideoId
} from './youtube-transcript.ts'

test('youtubeVideoId accepts watch, embed, and youtu.be URLs', () => {
  assert.equal(youtubeVideoId('https://www.youtube.com/watch?v=7RVf25Rg0Mc'), '7RVf25Rg0Mc')
  assert.equal(youtubeVideoId('https://youtu.be/7RVf25Rg0Mc?t=12'), '7RVf25Rg0Mc')
  assert.equal(youtubeVideoId('https://www.youtube.com/embed/7RVf25Rg0Mc'), '7RVf25Rg0Mc')
  assert.equal(youtubeVideoId('https://example.org/watch?v=7RVf25Rg0Mc'), null)
})

test('parseTimedtextXml merges segment text', () => {
  const xml = `<?xml version="1.0"?><timedtext format="3"><body>
<p t="0" d="1000"><s>Hello,</s><s t="200"> world</s></p>
<p t="1000" d="500" a="1"></p>
<p t="1100" d="800"><s>Again.</s></p>
</body></timedtext>`
  assert.equal(parseTimedtextXml(xml), 'Hello, world\nAgain.')
})

test('parseWireMagicCaptions reads event segments', () => {
  const raw = JSON.stringify({
    wireMagic: 'pb3',
    events: [
      { segs: [{ utf8: 'So,' }, { utf8: ' agents', tOffsetMs: 200 }] },
      { segs: [{ utf8: '\n' }] },
      { segs: [{ utf8: 'work.' }] }
    ]
  })
  assert.equal(parseWireMagicCaptions(raw), 'So, agents\nwork.')
})

test('parseWebVtt drops timestamps and tags', () => {
  const vtt = `WEBVTT

00:00:00.000 --> 00:00:02.000
Hello <c>there</c>

00:00:02.000 --> 00:00:04.000
World`
  assert.equal(parseWebVtt(vtt), 'Hello there\nWorld')
})

test('formatYouTubeDocument includes title and transcript sections', () => {
  const doc = formatYouTubeDocument({
    videoId: 'abc',
    title: 'Demo',
    author: 'Author',
    lengthSeconds: 120,
    description: 'About the demo.',
    captionLanguage: 'en',
    captionKind: 'asr'
  }, 'Line one.\nLine two.')
  assert.match(doc, /^# Demo/)
  assert.match(doc, /## Transcript/)
  assert.match(doc, /Line one/)
})
