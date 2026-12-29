<script setup lang="ts">
import { useRouter, RouterLink } from 'vue-router'
import { LogOut } from 'lucide-vue-next'
import { logout, rolePaths, useAction, user } from '../lib/state'
import { statusLabel } from '../lib/format'
import Feedback from './Feedback.vue'
const router = useRouter()
const { busy, error, run } = useAction()
</script>

<template>
  <header class="page-head"><h1>我的帳戶</h1></header>
  <section v-if="user" class="panel stack narrow">
    <div><span class="quiet">登入電子郵件</span><h2 class="wrap">{{ user.email }}</h2></div>
    <span class="quiet">{{ user.roles.length > 1 ? '切換角色視角' : '角色' }}</span>
    <div class="actions">
      <RouterLink v-for="role in user.roles" :key="role" class="button secondary" :to="rolePaths[role]">{{ statusLabel(role) }}</RouterLink>
    </div>
    <Feedback :error="error" :busy="busy" />
    <div><button class="danger" :disabled="busy" @click="run(async () => { await logout(); await router.replace('/login') })"><LogOut :size="17" /> 登出</button></div>
  </section>
</template>
