import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { SshProfiles, type SshCredentials } from './ssh-profiles.ts'

function loopback(address: string | undefined): boolean {
  return address === '::1' || /^127(?:\.\d{1,3}){3}$/.test(address?.replace(/^::ffff:/, '') ?? '')
}

function allowed(request: IncomingMessage, origin: string): boolean {
  return request.method === 'POST' && loopback(request.socket.remoteAddress) &&
    loopback(request.socket.localAddress) &&
    request.headers.origin === origin && request.headers.host === new URL(origin).host &&
    request.headers['sec-fetch-site'] === 'same-origin' &&
    request.headers['content-type'] === 'application/json'
}

function respond(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(value))
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 64 * 1024) {
      request.resume()
      throw new Error('invalid-request')
    }
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function mountSshProfiles(ctx: Context): void {
  let vault: SshCredentials | undefined
  ctx.inject(['credentials'], (child) => {
    child.effect(() => {
      const provider = child.credentials
      const key = (id: string) => ('coding-suite/ssh-' + id) as Parameters<typeof provider.describeRecord>[0]
      const adapter: SshCredentials = {
        has: async id => (await provider.describeRecord(key(id))).configured,
        read: async id => {
          const record = await provider.readRecord(key(id))
          return record?.kind === 'api-key' ? record.key : undefined
        },
        write: async (id, value) => {
          if (value === null) await provider.deleteRecord(key(id))
          else await provider.modifyRecord(key(id), async () => ({ kind: 'api-key', key: value }))
        },
      }
      vault = adapter
      return () => { if (vault === adapter) vault = undefined }
    })
  })
  const profiles = new SshProfiles(
    resolve(process.env.DSH_HOME?.trim() || resolve(homedir(), '.dsh'), 'coding-suite', 'ssh-profiles.json'),
    () => vault,
  )
  ctx.inject(['systemPrompt'], (child) => {
    child.systemPrompt.context({
      name: 'coding-suite:ssh-profiles',
      order: 1062,
      required: true,
      interpolate: false,
      text: ({ scope }) => {
        const session = (scope as { id?: unknown } | undefined)?.id
        return profiles.context(typeof session === 'string' ? session : undefined)
      },
    })
  })
  ctx.inject(['webServer'], (child) => {
    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: '/api/coding-suite/ssh-profiles',
      async handler(request, response) {
        if (!allowed(request, child.webServer.getOrigin())) {
          respond(response, 403, { error: 'local-only' })
          return
        }
        try {
          respond(response, 200, await profiles.dispatch(await readBody(request)))
        } catch (error) {
          // Validation errors may contain request data. Return only fixed codes.
          const code = error instanceof Error ? error.message : ''
          if (code === 'credentials-unavailable' || code === 'missing-profile') {
            respond(response, 409, { error: code })
          } else if (error instanceof SyntaxError || (error instanceof Error && error.name === 'ZodError') ||
            code === 'invalid-request') {
            respond(response, 400, { error: 'invalid-request' })
          } else {
            respond(response, 500, { error: 'storage-error' })
          }
        }
      },
    }))
  })
}
