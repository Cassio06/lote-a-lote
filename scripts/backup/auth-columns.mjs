// Identidades dos membros do app, conforme o ensaio de restauração do MVP-02.
export const USER_COLUMNS = ['id', 'instance_id', 'aud', 'role', 'email', 'email_confirmed_at', 'raw_app_meta_data', 'raw_user_meta_data', 'is_super_admin', 'created_at', 'updated_at', 'is_sso_user', 'is_anonymous']
export const IDENTITY_COLUMNS = ['id', 'provider_id', 'user_id', 'identity_data', 'provider', 'created_at', 'updated_at']
// Somente na restauração: GoTrue espera strings vazias para tokens ausentes.
export const EMPTY_TOKEN_COLUMNS = ['confirmation_token', 'recovery_token', 'email_change_token_new', 'email_change', 'email_change_token_current', 'phone_change', 'phone_change_token', 'reauthentication_token']
