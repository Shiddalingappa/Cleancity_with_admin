// CleanCity Supabase settings. Fill in your project's public URL and anon/publishable key.
// This key is designed for frontend use. Never put a service_role/secret key here.
window.CLEANCITY_SUPABASE_URL = 'https://xjypydwzadhawsgzvwiq.supabase.co';
window.CLEANCITY_SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhqeXB5ZHd6YWRoYXdzZ3p2d2lxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU2ODE1MTksImV4cCI6MjExMTI1NzUxOX0._90sy5HmgHiXzRN1_10zROcqjyk-AYHVvhLFRzp0X8s';
window.supabaseClient = window.supabase.createClient(
  window.CLEANCITY_SUPABASE_URL,
  window.CLEANCITY_SUPABASE_KEY
);
