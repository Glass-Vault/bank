// Checks that every example in the OpenAPI document keeps the rules in docs/specs/D0.3-openapi.md.
// Redocly's lint already checks each example against its schema; this test checks the rules a
// schema cannot express, so the mock server never shows a screen impossible data.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type JsonObject = { [key: string]: Json }

const DOCUMENT_URL = new URL('../../../api/src/main/resources/openapi.yaml', import.meta.url)
const doc = parse(readFileSync(DOCUMENT_URL, 'utf8')) as JsonObject

function resolve(node: Json): Json {
  if (node && typeof node === 'object' && !Array.isArray(node) && typeof node.$ref === 'string') {
    const path = node.$ref.replace(/^#\//, '').split('/')
    return resolve(path.reduce<Json>((at, key) => (at as JsonObject)[key.replace(/~1/g, '/')], doc))
  }
  return node
}

function obj(node: Json): JsonObject {
  return resolve(node) as JsonObject
}

interface Example {
  where: string
  status: number
  mediaType: string
  value: Json
}

/** Every example of every response, in paths and in components, with its status code. */
function responseExamples(): Example[] {
  const found: Example[] = []
  for (const [path, item] of Object.entries(obj(doc.paths))) {
    for (const [method, operation] of Object.entries(obj(item))) {
      if (method === 'parameters') continue
      for (const [status, response] of Object.entries(obj(obj(operation).responses))) {
        for (const [mediaType, media] of Object.entries(obj(obj(response).content ?? {}))) {
          for (const [name, example] of Object.entries(obj(obj(media).examples ?? {}))) {
            found.push({
              where: `${method.toUpperCase()} ${path} ${status} ${name}`,
              status: Number(status),
              mediaType,
              value: obj(example).value,
            })
          }
        }
      }
    }
  }
  return found
}

function examplesOf(operationPath: string, method: string, status: string): Example[] {
  return responseExamples().filter((e) => e.where.startsWith(`${method} ${operationPath} ${status} `))
}

const examples = responseExamples()
const MAX_SAFE = Number.MAX_SAFE_INTEGER
const NUMBER_FIELDS = new Set([
  'booked',
  'reserved',
  'available',
  'overdraftLimit',
  'amount',
  'bookedChange',
  'reservedChange',
  'eventTime',
  'recordedTime',
])
const PROBLEM_STATUS: Record<string, number> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409,
  SHARD_UNAVAILABLE: 503,
  TIMEOUT: 504,
  INTERNAL: 500,
}

function* fields(node: Json, path = ''): Generator<[string, string, Json]> {
  if (Array.isArray(node)) {
    for (const [i, child] of node.entries()) yield* fields(child, `${path}[${i}]`)
  } else if (node && typeof node === 'object') {
    for (const [key, child] of Object.entries(node)) {
      yield [key, `${path}.${key}`, child]
      yield* fields(child, `${path}.${key}`)
    }
  }
}

function sequenceOf(id: string): number {
  return Number(id.split('/')[1])
}

describe('OpenAPI examples', () => {
  it('finds the examples', () => {
    expect(examplesOf('/accounts', 'GET', '200').length).toBeGreaterThanOrEqual(2)
    expect(examplesOf('/accounts/{accountId}/transfers', 'POST', '201').length).toBe(4)
    expect(examplesOf('/accounts/{accountId}/history', 'GET', '200').length).toBe(4)
  })

  it('has only integer money and times within 2^53 - 1', () => {
    for (const example of examples) {
      for (const [key, path, value] of fields(example.value)) {
        if (!NUMBER_FIELDS.has(key)) continue
        expect(Number.isSafeInteger(value), `${example.where}${path} = ${String(value)}`).toBe(true)
        expect(Math.abs(value as number)).toBeLessThanOrEqual(MAX_SAFE)
      }
    }
  })

  it('keeps the balance rules on every account', () => {
    for (const example of examplesOf('/accounts', 'GET', '200')) {
      for (const account of obj(example.value).accounts as JsonObject[]) {
        const { id, booked, reserved, available, overdraftLimit } = account as Record<string, number>
        const where = `${example.where} ${id}`
        expect(booked, `${where}: booked = available + reserved`).toBe(available + reserved)
        expect(reserved, `${where}: reserved >= 0`).toBeGreaterThanOrEqual(0)
        expect(overdraftLimit, `${where}: overdraftLimit >= 0`).toBeGreaterThanOrEqual(0)
        expect(available, `${where}: available >= -overdraftLimit`).toBeGreaterThanOrEqual(-overdraftLimit)
      }
    }
  })

  it('gives a reason exactly to rejected and cancelled transfers', () => {
    const transfers = [
      ...examplesOf('/accounts/{accountId}/transfers', 'POST', '201'),
      ...examplesOf('/accounts/{accountId}/transfers/{transferId}', 'GET', '200'),
    ]
    expect(transfers.length).toBe(8)
    for (const example of transfers) {
      const transfer = obj(example.value)
      const needsReason = transfer.status === 'REJECTED' || transfer.status === 'CANCELLED'
      expect('reason' in transfer, `${example.where}: reason with status ${String(transfer.status)}`).toBe(needsReason)
      expect(transfer.amount as number, `${example.where}: amount > 0`).toBeGreaterThan(0)
      expect(transfer.from, `${example.where}: from differs from to`).not.toBe(transfer.to)
    }
  })

  it('lists history newest first with unique ids, and ends the last pages', () => {
    for (const example of examplesOf('/accounts/{accountId}/history', 'GET', '200')) {
      const page = obj(example.value)
      const ids = (page.items as JsonObject[]).map((item) => item.id as string)
      const sequences = ids.map(sequenceOf)
      expect(new Set(ids).size, `${example.where}: unique ids`).toBe(ids.length)
      expect(sequences, `${example.where}: newest first`).toEqual([...sequences].sort((a, b) => b - a))
      if (example.where.endsWith(' last-page') || example.where.endsWith(' empty')) {
        expect(page.nextCursor, `${example.where}: nextCursor`).toBeNull()
      }
    }
  })

  it('gives every problem a code that matches its status', () => {
    const problems = examples.filter((e) => e.mediaType === 'application/problem+json')
    expect(problems.length).toBeGreaterThan(0)
    for (const example of problems) {
      const problem = obj(example.value)
      const code = problem.code as string
      expect(PROBLEM_STATUS[code], `${example.where}: known code ${code}`).toBeDefined()
      expect(example.status, `${example.where}: ${code} goes with ${PROBLEM_STATUS[code]}`).toBe(PROBLEM_STATUS[code])
      expect(problem.status, `${example.where}: body status`).toBe(example.status)
    }
  })
})
