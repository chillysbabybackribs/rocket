import { isAbsolute } from 'node:path'
import type { Aspect, ImageRunner, MadePicture } from '../image.ts'
import { messageOf, stringOf } from '../json.ts'
import { failureResult, textResult, type Tool } from './registry.ts'

// Codex's image generation, for every provider. The picture is made in a hidden Codex turn
// (image.ts) and the caller gets its file path, not the pixels: a model that wants to see it
// reads the file. Nothing of the run joins the
// calling chat's transcript but this call and its answer.

const MAX_REFERENCES = 4
const ASPECTS: Aspect[] = ['square', 'landscape', 'portrait']

const DESCRIPTION = 'Codex image generation to a file (~20s, uses Codex image quota). Only when the user wants a new picture or generative edit — not crop, zoom, resize or inspect. Returns saved path; read or open from library.'

export function imageTools(runner: () => ImageRunner): Tool[] {
  return [{
    name: 'generate_image',
    description: DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Subject, style, lighting, exclusions.' },
        aspect: { type: 'string', enum: ASPECTS, description: 'Shape; omit to let Codex choose.' },
        reference_images: {
          type: 'array', items: { type: 'string' },
          description: `Absolute paths for edit/style reference (at most ${MAX_REFERENCES}).`
        }
      },
      required: ['prompt'], additionalProperties: false
    },
    run: async (args, context) => {
      const prompt = stringOf(args.prompt).trim()
      if (!prompt) return failureResult('IMAGE_PROMPT', 'Say what the picture should show, then call generate_image again.')
      const aspect = ASPECTS.find((entry) => entry === args.aspect)
      if (args.aspect !== undefined && !aspect) return failureResult('IMAGE_ASPECT', `aspect must be one of ${ASPECTS.join(', ')}.`)
      const references = Array.isArray(args.reference_images) ? args.reference_images.map(stringOf).filter(Boolean) : []
      if (references.length > MAX_REFERENCES) return failureResult('IMAGE_REFERENCES', `Give at most ${MAX_REFERENCES} reference pictures.`)
      const relative = references.find((path) => !isAbsolute(path))
      if (relative) return failureResult('IMAGE_REFERENCES', `${relative} is not an absolute path. Give each reference picture's full path.`)
      try {
        const made: MadePicture = await runner().generate({ prompt, ...(aspect ? { aspect } : {}), ...(references.length ? { references } : {}) }, context.chatId)
        return textResult(`Made ${made.width}×${made.height} picture, saved at ${made.path}\nCodex's reading of the brief: ${made.caption || '(none given)'}`)
      } catch (error) {
        return failureResult('IMAGE_GENERATION', messageOf(error), 'operation')
      }
    }
  }]
}
