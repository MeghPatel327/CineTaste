"use client";

import { useAppStore } from "@/lib/appStore";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/Notifications";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import Link from "next/link";
import { CinemaFrame } from "@/components/CinemaFrame";

export default function LoginPage() {
  const router = useRouter();
  const { dispatch } = useAppStore();
  const [loading, setLoading] = useState(false);
  const [formData, setFormData] = useState({ username: "", password: "" });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });
      const data = await res.json();
      
      if (res.ok) {
        dispatch({type:"SET_USER",payload:{username:data.data.username,role:data.data.role}});
        toast.success("Logged in successfully");
        router.push("/dashboard");
        router.refresh();
      } else {
        toast.error(data.message || "Failed to login");
      }
    } catch (err) {
      toast.error("An error occurred");
    } finally {
      setLoading(false);
    }
  };

  return (
    <CinemaFrame form>
      <section className="ct-form space-y-6">
        <header className="space-y-2">
          <h1 className="font-heading text-3xl font-bold">Welcome back</h1>
          <p className="text-muted-foreground">Sign in to your personal library.</p>
        </header>
        <form className="space-y-6" onSubmit={handleSubmit}>
          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70" htmlFor="username">
                Username
              </label>
              <Input
                id="username" autoComplete="username"
                type="text"
                required
                className="mt-2"
                value={formData.username}
                onChange={(e) => setFormData({ ...formData, username: e.target.value })}
              />
            </div>
            <div>
              <label className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70" htmlFor="password">
                Password
              </label>
              <Input
                id="password"
                type="password" autoComplete="current-password"
                required
                className="mt-2"
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
              />
            </div>
          </div>
          
          <Button type="submit" className="w-full" disabled={loading} aria-busy={loading}>
            {loading ? "Signing in..." : "Sign in"}
          </Button>
        </form>

        <div className="text-center text-sm">
          <p className="text-muted-foreground">
            Don't have an account?{" "}
            <Link href="/register" className="font-medium text-primary hover:underline">
              Register here
            </Link>
          </p>
        </div>
      </section>
    </CinemaFrame>
  );
}
