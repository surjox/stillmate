# Stillmate 📸

### Little moments. Beautifully kept.

Stillmate is an online photobooth designed to make capturing memories feel a little more special. Whether you're taking pictures on your own, sharing a booth with friends, or creating a photo strip with someone miles away, Stillmate gives every moment its own little frame.

## ✨ Features

### Classic Booth
Your own little photobooth, right in your browser.

- Capture solo or group photographs.
- Choose between 2–6 frames per photo strip.
- Apply different photographic filters:
  - Natural
  - Warm
  - Faded
  - Mono
- Add captions to your photo strips.
- Preview and export your finished strip.

### Together, Apart
A photobooth for two people, even when they aren't in the same place.

1. One person creates a session.
2. They capture their photographs.
3. They share an invitation link.
4. The other person joins and completes the remaining half of the strip.

The result is one shared photo strip, made by two people in two different places.

## 🎞️ The idea

Most photographs are taken and quickly forgotten. Stillmate is built around a simpler idea: give those little moments somewhere worth keeping.

A familiar photobooth experience, a touch of nostalgia, and a way to make memories together—without needing to be in the same room.

## 🛠️ Technology

Stillmate uses a modern web application stack with Supabase powering its backend services.

- **Frontend:** See project configuration for the exact framework and libraries.
- **Backend:** Supabase
- **Database:** Supabase PostgreSQL
- **Storage:** Supabase Storage
- **Server-side logic:** Supabase Edge Functions

## 🚀 Getting Started

### Prerequisites

Before running the project locally, make sure you have:

- Node.js and npm
- Git
- A Supabase project with the required backend configuration

### Installation

Clone the repository:

```bash
git clone <YOUR_REPOSITORY_URL>
cd stillmate
```

Install dependencies:

```bash
npm install
```

### Environment Configuration

Create a `.env` file in the project root and configure the environment variables required by the application.

Refer to the project's environment configuration and Supabase setup before adding variable names or values.

**Never commit private API keys, service-role keys, or other secrets to version control.**

### Run Locally

Use the development command defined in `package.json`:

```bash
npm run dev
```

Open the local URL printed in your terminal.

## 🔒 Privacy & Security

Stillmate uses Supabase for session management, backend operations, and photo storage.

The application is designed with privacy in mind:

- Photo storage is private rather than publicly accessible.
- Session access is controlled through invitation-based workflows.
- Temporary access to stored photographs uses signed URLs.
- Session and upload operations are subject to backend validation and rate limits.
- Temporary session data is intended to expire rather than remain indefinitely.

## 🌐 Deployment

Stillmate can be deployed using a compatible frontend hosting provider and a configured Supabase backend.

Before deployment, ensure that:

- Production environment variables are configured.
- Supabase migrations have been applied.
- Required Edge Functions are deployed.
- Storage buckets and access policies are configured.
- Production URLs and invitation flows are tested.

## 💌 A little reminder

Stillmate isn't just about taking pictures.

It's about keeping the moments that might otherwise disappear.

**Capture the moment. Keep the feeling.**

---

*Made with care, for the moments worth remembering.*
