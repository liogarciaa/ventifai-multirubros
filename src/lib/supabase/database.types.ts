export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type AppointmentStatus = "pending" | "confirmed" | "completed" | "cancelled";

export type Database = {
  public: {
    Tables: {
      tenants: {
        Row: {
          id: string;
          slug: string;
          name: string;
          rubro: "barberia" | "manicuria" | "estetica" | "peluqueria";
          timezone: string;
          status: "active" | "suspended";
          activo: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          slug: string;
          name: string;
          rubro: Database["public"]["Tables"]["tenants"]["Row"]["rubro"];
          timezone?: string;
          status?: "active" | "suspended";
          activo?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["tenants"]["Insert"]>;
        Relationships: [];
      };
      tenant_photos: {
        Row: {
          id: string;
          tenant_id: string;
          object_path: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          tenant_id: string;
          object_path: string;
          created_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["tenant_photos"]["Insert"]>;
        Relationships: [];
      };
      tenant_memberships: {
        Row: { tenant_id: string; user_id: string; role: string; created_at: string };
        Insert: { tenant_id: string; user_id: string; role: string };
        Update: { role?: string };
        Relationships: [];
      };
      services: {
        Row: {
          id: string;
          tenant_id: string;
          name: string;
          description: string | null;
          duration_minutes: number;
          price: number;
          currency: string;
          deposit_type: "none" | "fixed" | "percentage";
          deposit_value: number;
          is_active: boolean;
          sort_order: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          tenant_id: string;
          name: string;
          description?: string | null;
          duration_minutes: number;
          price: number;
          currency?: string;
          deposit_type?: "none" | "fixed" | "percentage";
          deposit_value?: number;
          is_active?: boolean;
          sort_order?: number;
        };
        Update: Partial<Database["public"]["Tables"]["services"]["Insert"]>;
        Relationships: [];
      };
      professionals: {
        Row: {
          id: string;
          tenant_id: string;
          display_name: string;
          slot_duration_minutes: number;
          public_bio: string | null;
          avatar_url: string | null;
          is_active: boolean;
          sort_order: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          tenant_id: string;
          display_name: string;
          slot_duration_minutes?: number;
          public_bio?: string | null;
          avatar_url?: string | null;
          is_active?: boolean;
          sort_order?: number;
        };
        Update: Partial<Database["public"]["Tables"]["professionals"]["Insert"]>;
        Relationships: [];
      };
      professional_working_hours: {
        Row: {
          tenant_id: string;
          professional_id: string;
          weekday: number;
          start_time: string;
          end_time: string;
        };
        Insert: {
          tenant_id: string;
          professional_id: string;
          weekday: number;
          start_time: string;
          end_time: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["professional_working_hours"]["Insert"]
        >;
        Relationships: [];
      };
      appointments: {
        Row: {
          id: string;
          tenant_id: string;
          professional_id: string;
          service_id: string;
          customer_user_id: string | null;
          customer_name: string;
          customer_email: string | null;
          cliente_whatsapp: string | null;
          origen: "web" | "manual";
          starts_at: string;
          ends_at: string;
          status: AppointmentStatus;
          expires_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          tenant_id: string;
          professional_id: string;
          service_id: string;
          customer_user_id?: string | null;
          customer_name: string;
          customer_email?: string | null;
          cliente_whatsapp?: string | null;
          origen: "web" | "manual";
          starts_at: string;
          ends_at: string;
          status?: AppointmentStatus;
          expires_at?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["appointments"]["Insert"]>;
        Relationships: [];
      };
      payments: {
        Row: {
          id: string;
          tenant_id: string;
          appointment_id: string;
          provider: "mercado_pago";
          provider_payment_id: string | null;
          preference_id: string | null;
          mp_order_id: string | null;
          external_reference: string;
          idempotency_key: string | null;
          status: "created" | "pending" | "approved" | "rejected" | "cancelled" | "refunded" | "charged_back";
          amount: number;
          currency: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          tenant_id: string;
          appointment_id: string;
          provider: "mercado_pago";
          provider_payment_id?: string | null;
          preference_id?: string | null;
          mp_order_id?: string | null;
          external_reference: string;
          idempotency_key?: string | null;
          status: Database["public"]["Tables"]["payments"]["Row"]["status"];
          amount: number;
          currency?: string;
        };
        Update: Partial<Database["public"]["Tables"]["payments"]["Insert"]>;
        Relationships: [];
      };
      mercado_pago_connections: {
        Row: {
          tenant_id: string;
          mp_user_id: string;
          access_token_encrypted: string;
          refresh_token_encrypted: string;
          mp_token_expires_at: string;
          connected_at: string;
        };
        Insert: {
          tenant_id: string;
          mp_user_id: string;
          access_token_encrypted: string;
          refresh_token_encrypted: string;
          mp_token_expires_at: string;
          connected_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["mercado_pago_connections"]["Insert"]
        >;
        Relationships: [];
      };
      mercado_pago_oauth_states: {
        Row: {
          state_hash: string;
          tenant_id: string;
          user_id: string;
          expires_at: string;
          consumed_at: string | null;
          created_at: string;
        };
        Insert: {
          state_hash: string;
          tenant_id: string;
          user_id: string;
          expires_at: string;
          consumed_at?: string | null;
          created_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["mercado_pago_oauth_states"]["Insert"]
        >;
        Relationships: [];
      };
      mercado_pago_webhook_events: {
        Row: {
          event_key: string;
          mp_order_id: string;
          topic: string;
          action: string | null;
          status: "pending" | "processed" | "needs_review";
          attempts: number;
          last_error: string | null;
          received_at: string;
          processed_at: string | null;
        };
        Insert: {
          event_key: string;
          mp_order_id: string;
          topic: string;
          action?: string | null;
          status?: "pending" | "processed" | "needs_review";
          attempts?: number;
          last_error?: string | null;
          received_at?: string;
          processed_at?: string | null;
        };
        Update: Partial<
          Database["public"]["Tables"]["mercado_pago_webhook_events"]["Insert"]
        >;
        Relationships: [];
      };
      blocked_times: {
        Row: {
          id: string;
          tenant_id: string;
          professional_id: string | null;
          starts_at: string;
          ends_at: string;
          kind: "feriado" | "vacaciones" | "bloqueo_manual";
          description: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          tenant_id: string;
          professional_id?: string | null;
          starts_at: string;
          ends_at: string;
          kind: "feriado" | "vacaciones" | "bloqueo_manual";
          description?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["blocked_times"]["Insert"]>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      public_booking_tenants: {
        Args: { p_tenant_slug: string };
        Returns: {
          slug: string;
          name: string;
          rubro: string;
          timezone: string;
          activo: boolean;
        }[];
      };
      public_booking_photos: {
        Args: { p_tenant_slug: string };
        Returns: { object_path: string }[];
      };
      public_booking_services: {
        Args: { p_tenant_slug: string };
        Returns: {
          service_id: string;
          name: string;
          duration_minutes: number;
          price: number;
          currency: string;
          deposit_type: "none" | "fixed" | "percentage";
          deposit_value: number;
        }[];
      };
      public_booking_professionals: {
        Args: { p_tenant_slug: string };
        Returns: {
          professional_id: string;
          display_name: string;
          public_bio: string | null;
          slot_duration_minutes: number;
        }[];
      };
      public_booking_professional_hours: {
        Args: { p_tenant_slug: string };
        Returns: {
          professional_id: string;
          weekday: number;
          desde: string;
          hasta: string;
        }[];
      };
      public_booking_appointments: {
        Args: {
          p_tenant_slug: string;
          p_range_start: string;
          p_range_end: string;
        };
        Returns: {
          professional_id: string;
          starts_at: string;
          ends_at: string;
          status: AppointmentStatus;
          expires_at: string | null;
        }[];
      };
      public_booking_blocked_times: {
        Args: {
          p_tenant_slug: string;
          p_range_start: string;
          p_range_end: string;
        };
        Returns: {
          professional_id: string | null;
          starts_at: string;
          ends_at: string;
        }[];
      };
      create_tenant_for_owner: {
        Args: { p_name: string; p_slug: string; p_rubro: string };
        Returns: string;
      };
      create_public_booking: {
        Args: {
          p_tenant_slug: string;
          p_service_id: string;
          p_professional_id: string;
          p_customer_name: string;
          p_customer_email: string | null;
          p_cliente_whatsapp: string;
          p_starts_at: string;
        };
        Returns: string;
      };
      save_professional_working_hours: {
        Args: {
          p_tenant_id: string;
          p_professional_id: string;
          p_hours: Json;
        };
        Returns: undefined;
      };
      apply_mercado_pago_order_update: {
        Args: {
          p_tenant_id: string;
          p_appointment_id: string;
          p_mp_order_id: string;
          p_provider_payment_id: string | null;
          p_payment_status: "pending" | "approved" | "rejected" | "cancelled" | "refunded" | "charged_back";
          p_total_paid_amount: number;
          p_currency: string;
        };
        Returns: boolean;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
