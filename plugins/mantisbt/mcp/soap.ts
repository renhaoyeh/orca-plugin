import { XMLParser } from 'fast-xml-parser'
import { z } from 'zod'
import { record } from '../src/json.ts'

const escapeText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export function projectUsersRequest(input: { username: string; token: string; projectId: string; access: number }) {
  return `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <s:Body>
    <m:mc_project_get_users xmlns:m="http://futureware.biz/mantisconnect" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
      <username xsi:type="xsd:string">${escapeText(input.username)}</username>
      <password xsi:type="xsd:string">${escapeText(input.token)}</password>
      <project_id xsi:type="xsd:integer">${escapeText(input.projectId)}</project_id>
      <access xsi:type="xsd:integer">${input.access}</access>
    </m:mc_project_get_users>
  </s:Body>
</s:Envelope>`
}

const parser = new XMLParser({
  removeNSPrefix: true,
  parseTagValue: false,
  ignoreAttributes: name => !/(^|:)arrayType$/.test(name),
  isArray: name => name === 'item',
})

const accountData = z.object({
  id: z.string().regex(/^[1-9]\d*$/).refine(value => Number.isSafeInteger(Number(value))),
  name: z.string().trim().min(1),
  real_name: z.string().optional().default(''),
})
const userList = z.object({
  '@_arrayType': z.string().optional(),
  item: z.array(accountData).default([]),
}).strict()

export function projectUsersResponse(xml: string) {
  const invalid = 'Invalid MantisBT SOAP project user list.'
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error(invalid)
  let document: unknown
  try {
    document = parser.parse(xml, true)
  } catch {
    throw Error(invalid)
  }
  const envelope = record(record(document).Envelope)
  const body = record(envelope.Body)
  if ('Fault' in body) throw Error('MantisBT SOAP could not list project users. Check SOAP access and account permissions.')
  const result = userList.safeParse(record(body.mc_project_get_usersResponse).return)
  if (!result.success) throw Error(invalid)
  const { item: users, '@_arrayType': arrayType } = result.data
  const count = arrayType?.match(/AccountData\[(\d+)\]$/)?.[1]
  if (arrayType !== undefined && Number(count) !== users.length) throw Error(invalid)
  if (new Set(users.map(user => user.id)).size !== users.length) throw Error(invalid)
  return users
}
