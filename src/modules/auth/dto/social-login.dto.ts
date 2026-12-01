import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';

export const LOGIN_PROVIDER_SLUGS = ['google', 'facebook', 'tiktok', 'instagram'] as const;
export type LoginProviderSlug = (typeof LOGIN_PROVIDER_SLUGS)[number];

export class StartSocialLoginDto {
  @ApiProperty({
    example: 'cebi://social-return',
    description: "The app's own link (Linking.createURL), where the browser ends up. Only the app's schemes are accepted.",
  })
  @IsString()
  @MaxLength(200)
  redirectUrl: string;

  @ApiProperty({
    description: 'SHA-256 of a random secret the app keeps (codeVerifier), as base64url without padding. Same as PKCE S256.',
  })
  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'codeChallenge must be a base64url SHA-256' })
  codeChallenge: string;
}

export class FinishSocialLoginDto {
  @ApiProperty({ description: 'From the link back into the app (?ticket=...). Works once, for a few minutes.' })
  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'ticket is not valid' })
  ticket: string;

  @ApiProperty({ description: 'The secret behind codeChallenge' })
  @Matches(/^[A-Za-z0-9._~-]{43,128}$/, { message: 'codeVerifier must be 43 to 128 letters, numbers or -._~' })
  codeVerifier: string;
}

// Responses (document the API)

export class AuthUrlDto {
  @ApiProperty({ description: "The provider's sign-in page. Open it in the in-app browser (never a webview)." })
  authUrl: string;
}

export class LoginMethodDto {
  @ApiProperty({ enum: LOGIN_PROVIDER_SLUGS })
  provider: LoginProviderSlug;
  @ApiProperty({ description: 'False when this login is not set up on the server yet' })
  available: boolean;
  @ApiProperty()
  linked: boolean;
  @ApiProperty({ type: String, nullable: true, example: '@mayaeats', description: 'Which account is linked' })
  label: string | null;
}
