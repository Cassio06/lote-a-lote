export interface ProvisionOwnerInput {
  readonly supabaseUrl: string
  readonly serviceRoleKey: string
  readonly email: string
  readonly password: string
  readonly companyName: string
  readonly timezone?: string
}

export interface ProvisionOwnerResult {
  readonly userId: string
  readonly email: string
  readonly company: {
    readonly id: string
    readonly name: string
    readonly timezone: string
  }
  readonly membership: {
    readonly id: string
    readonly company_id: string
    readonly user_id: string
    readonly role: 'owner'
    readonly status: 'active' | 'revoked'
  }
}

export function provisionOwner(input: ProvisionOwnerInput): Promise<ProvisionOwnerResult>
