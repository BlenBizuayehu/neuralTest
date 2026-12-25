use lettre::message::header::ContentType;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

/// Read a required SMTP setting from the environment (loaded from `.env` by `main.rs`).
fn smtp_env(name: &str) -> Result<String, String> {
    match std::env::var(name) {
        Ok(value) if !value.trim().is_empty() => Ok(value.trim().to_string()),
        _ => Err(format!(
            "Email is not configured: set {name} in the .env file (see SMTP_USERNAME / SMTP_PASSWORD)."
        )),
    }
}

/// Send a verification email with a 6-digit code.
///
/// Credentials come from the environment, never from source code:
/// - `SMTP_USERNAME`: full Gmail address
/// - `SMTP_PASSWORD`: 16-character Gmail App Password (not the normal Gmail password)
///
/// This is used by `db::register_user` and `db::generate_reset_code`.
pub async fn send_verification_email(to_email: &str, code: &str) -> Result<(), String> {
    let smtp_username = smtp_env("SMTP_USERNAME")?;
    // Gmail shows app passwords in groups of four; strip the spaces if pasted that way.
    let smtp_password = smtp_env("SMTP_PASSWORD")?.replace(' ', "");

    // Build HTML email
    let email = Message::builder()
        .from(
            smtp_username
                .parse()
                .map_err(|e: lettre::address::AddressError| e.to_string())?,
        )
        .to(
            to_email
                .parse()
                .map_err(|e: lettre::address::AddressError| e.to_string())?,
        )
        .subject("Project Neural Verification Code")
        .header(ContentType::TEXT_HTML)
        .body(format!(
            "<h2>Project Neural Verification</h2>\
             <p>Your verification code is:</p>\
             <p><b style='font-size: 24px; letter-spacing: 4px;'>{code}</b></p>\
             <p>This code will expire soon. If you did not request this, you can ignore this email.</p>"
        ))
        .map_err(|e: lettre::error::Error| e.to_string())?;

    let creds = Credentials::new(smtp_username, smtp_password);

    // Use Gmail over STARTTLS (port 587) with rustls via AsyncSmtpTransport.
    // This matches the `tokio1` + `tokio1-rustls-tls` features you enabled in Cargo.toml.
    let mailer: AsyncSmtpTransport<Tokio1Executor> =
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay("smtp.gmail.com")
            .map_err(|e| e.to_string())?
            .credentials(creds)
            .build();

    // Send the email asynchronously
    mailer.send(email).await.map_err(|e| e.to_string())?;

    Ok(())
}
