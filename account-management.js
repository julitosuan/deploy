(function(){
  'use strict';

  var auth = window.KSurplusAuth;
  if (!auth) return;

  var session;
  try {
    session = (window.AdminShell && window.AdminShell.getSession && window.AdminShell.getSession()) || auth.requireAdmin();
  } catch(e) {
    return;
  }

  var permissions = session.permissions || {};
  var canManageAccounts = permissions.accounts && permissions.accounts.manage;
  if (!canManageAccounts) {
    return;
  }
  var isSuperAdmin = session.user.role === 'superAdmin';

  // API base URL for server requests
  var API_BASE_URL = (window.APP_API_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');

  var roleOptions = auth.getRoleOptions();
  var adminTableBody = document.getElementById('admin-users-table');
  var rolesMatrixBody = document.getElementById('roles-matrix-body');
  var activityContainer = document.querySelector('.activity-log');
  // Modal overlay wrapper for signup form
  var signupFormWrapper = document.getElementById('signup-form-overlay');
  var signupButton = document.getElementById('signup-new-btn');
  var cancelSignupBtn = document.getElementById('cancel-signup');
  var newAccountForm = document.getElementById('new-account-form');

  var PERMISSION_COLUMNS = [
    { key: 'inventory.view', label: 'View Inventory' },
    { key: 'inventory.edit', label: 'Edit Inventory' },
    { key: 'alerts.manage', label: 'Manage Alerts' },
    { key: 'sales.view', label: 'View Sales' },
    { key: 'customers.view', label: 'View Customers' },
    { key: 'accounts.manage', label: 'Manage Accounts' }
  ];

  function getUsers(){
    return auth.listUsers({ type: 'admin' }) || [];
  }

  function getRoleLabel(role){
    var def = auth.ROLE_DEFINITIONS && auth.ROLE_DEFINITIONS[role];
    return def ? def.label : role;
  }

  function getEffectivePermissions(user){
    if (!user) return {};
    if (typeof auth.getEffectivePermissions === 'function') {
      return auth.getEffectivePermissions(user);
    }
    var def = auth.ROLE_DEFINITIONS && auth.ROLE_DEFINITIONS[user.role];
    return def ? def.permissions || {} : {};
  }

  function permissionValue(perms, path){
    if (!perms) return false;
    var parts = path.split('.');
    var current = perms;
    for (var i = 0; i < parts.length; i++) {
      current = current[parts[i]];
      if (current === undefined) return false;
    }
    return !!current;
  }

  function formatLastActive(userId){
    var activity = auth.loadActivity();
    var entry = activity.find(function(item){ return item.actorId === userId; });
    if (!entry) return '—';
    return new Date(entry.timestamp).toLocaleString();
  }

  function canModifyUser(target){
    if (!target) return false;
    if (target.id === session.user.id) return false;
    if (target.role === 'superAdmin' && session.user.role !== 'superAdmin') return false;
    return true;
  }

  function renderAdminTable(){
    if (!adminTableBody) return;
    var users = getUsers();
    if (!users.length) {
      adminTableBody.innerHTML = '<tr><td colspan="5" class="text-muted">No admin accounts found.</td></tr>';
      return;
    }
    adminTableBody.innerHTML = users.map(function(user){
      var modifiable = canModifyUser(user);
      return `
        <tr>
          <td>${user.name}</td>
          <td><span class="badge info">${getRoleLabel(user.role)}</span></td>
          <td><span class="badge ok">Active</span></td>
          <td>${formatLastActive(user.id)}</td>
          <td>
            <button class="btn-small btn-secondary" data-action="suspend" data-user="${user.id}" ${modifiable ? '' : 'disabled'}>Suspend</button>
            <button class="btn-small btn-danger" data-action="delete" data-user="${user.id}" ${modifiable ? '' : 'disabled'}>Delete</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderRolesMatrix(){
    if (!rolesMatrixBody) return;
    var users = getUsers();
    if (!users.length) {
      rolesMatrixBody.innerHTML = '<tr><td colspan="' + (2 + PERMISSION_COLUMNS.length) + '" class="text-muted">No roles to display.</td></tr>';
      return;
    }
    rolesMatrixBody.innerHTML = users.map(function(user){
      var perms = getEffectivePermissions(user);
      var canChangeRole = canModifyUser(user);
      var selectOptions = roleOptions.map(function(role){
        var disabled = role.value === 'superAdmin' && session.user.role !== 'superAdmin';
        return `<option value="${role.value}" ${role.value === user.role ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${role.label}</option>`;
      }).join('');
      return `
        <tr>
          <td>${user.name}</td>
          <td>
            <select class="role-select" data-user="${user.id}" ${canChangeRole ? '' : 'disabled'}>
              ${selectOptions}
            </select>
          </td>
          ${PERMISSION_COLUMNS.map(function(col){
            var hasAccess = permissionValue(perms, col.key);
            var checkboxId = `perm-${user.id}-${col.key.replace(/\./g,'-')}`;
            var disabledAttr = isSuperAdmin ? '' : 'disabled';
            var stateLabel = hasAccess ? 'Enabled' : 'Disabled';
            return `
              <td>
                <label class="permission-toggle" for="${checkboxId}">
                  <input type="checkbox" id="${checkboxId}" class="permission-checkbox" data-user="${user.id}" data-permission="${col.key}" ${hasAccess ? 'checked' : ''} ${disabledAttr} aria-label="${col.label} for ${user.name}">
                  <span class="permission-toggle-label">${stateLabel}</span>
                </label>
              </td>
            `;
          }).join('')}
        </tr>
      `;
    }).join('');
  }

  function bindAdminTableActions(){
    if (!adminTableBody) return;
    adminTableBody.addEventListener('click', function(e){
      var action = e.target.getAttribute('data-action');
      var userId = e.target.getAttribute('data-user');
      if (!action || !userId) return;
      if (action === 'suspend') suspendUser(userId);
      if (action === 'delete') deleteUser(userId);
    });
  }

  function bindRoleSelects(){
    if (!rolesMatrixBody) return;
    rolesMatrixBody.addEventListener('change', function(e){
      if (e.target.classList.contains('permission-checkbox')) return;
      if (!e.target.classList.contains('role-select')) return;
      var userId = e.target.getAttribute('data-user');
      var role = e.target.value;
      try {
        auth.updateUserRole(userId, role);
        auth.recordActivity(session.user.id, 'Updated role for ' + userId + ' to ' + getRoleLabel(role));
        renderAdminTable();
        renderRolesMatrix();
        updateActivityFeed();
      } catch(err) {
        alert(err.message || 'Unable to update role.');
      }
    });
  }

  function buildPermissionPatch(path, value){
    var parts = (path || '').split('.');
    var root = {};
    var current = root;
    parts.forEach(function(part, index){
      if (!part) return;
      if (index === parts.length - 1) {
        current[part] = value;
      } else {
        current[part] = current[part] && typeof current[part] === 'object' ? current[part] : {};
        current = current[part];
      }
    });
    return root;
  }

  function bindPermissionToggles(){
    if (!rolesMatrixBody || !isSuperAdmin) return;
    rolesMatrixBody.addEventListener('change', function(e){
      if (!e.target.classList.contains('permission-checkbox')) return;
      var userId = e.target.getAttribute('data-user');
      var permissionPath = e.target.getAttribute('data-permission');
      var enabled = e.target.checked;
      if (!userId || !permissionPath) return;
      if (typeof auth.updateUserPermissions !== 'function') {
        alert('Permission updates are not supported in this build.');
        renderRolesMatrix();
        return;
      }
      try {
        auth.updateUserPermissions(userId, buildPermissionPatch(permissionPath, enabled));
        auth.recordActivity(session.user.id, 'Updated ' + permissionPath + ' for ' + userId + ' (' + (enabled ? 'enabled' : 'disabled') + ')');
        renderRolesMatrix();
      } catch(err) {
        alert(err.message || 'Unable to update permissions.');
        e.target.checked = !enabled;
      }
    });
  }

  function suspendUser(userId){
    var users = getUsers();
    var user = users.find(function(u){ return u.id === userId; });
    if (!user) return;
    if (confirm('Suspend ' + user.name + '?')) {
      auth.recordActivity(session.user.id, 'Suspended user: ' + user.name);
      alert(user.name + ' has been flagged as suspended (demo).');
      updateActivityFeed();
    }
  }

  function deleteUser(userId){
    var users = getUsers();
    var user = users.find(function(u){ return u.id === userId; });
    if (!user) return;
    if (!canModifyUser(user)) return;
    if (confirm('Delete ' + user.name + '? This cannot be undone.')) {
      auth.deleteUser(userId);
      auth.recordActivity(session.user.id, 'Deleted user: ' + user.name);
      renderAdminTable();
      renderRolesMatrix();
      updateActivityFeed();
    }
  }

  function updateActivityFeed(){
    if (!activityContainer) return;
    var activity = auth.loadActivity();
    activityContainer.innerHTML = activity.slice(0, 10).map(function(item){
      return `
        <div class="activity-item">
          <span class="activity-time">${new Date(item.timestamp).toLocaleString()}</span>
          <span class="activity-user">${item.actorId}</span>
          <span class="activity-action">${item.action}</span>
        </div>
      `;
    }).join('');
  }

  if (signupButton && signupFormWrapper) {
    signupButton.addEventListener('click', function(){
      signupFormWrapper.style.display = 'flex';
    });
  }

  if (cancelSignupBtn && signupFormWrapper) {
    cancelSignupBtn.addEventListener('click', function(){
      signupFormWrapper.style.display = 'none';
      if (newAccountForm) newAccountForm.reset();
    });
  }

  if (newAccountForm) {
    newAccountForm.addEventListener('submit', function(e){
      e.preventDefault();
      var name = document.getElementById('new-username').value.trim();
      var email = document.getElementById('new-email') ? document.getElementById('new-email').value.trim() : '';
      var role = document.getElementById('new-role').value;
      var password = document.getElementById('new-password').value;
      var confirmPassword = document.getElementById('confirm-password').value;

      if (!name || !email) {
        alert('Name and email are required.');
        return;
      }
      if (password !== confirmPassword) {
        alert('Passwords do not match!');
        return;
      }
      
      // Call server to create real admin/staff account
      fetch(API_BASE_URL + '/api/auth/admin-signup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          name: name,
          email: email,
          password: password,
          role: role
        })
      })
      .then(function(response){
        return response.json().then(function(payload){
          if (!response.ok) {
            throw new Error(payload.error || 'Unable to create account.');
          }
          return payload;
        });
      })
      .then(function(result){
        var serverUser = result.user;
        // Mirror user in local auth store so tables/permissions work
        auth.createUser({
          id: String(serverUser.id),
          name: serverUser.username || name,
          email: serverUser.email,
          password: '', // password is managed on the server
          role: role,
          type: 'admin'
        });
        auth.recordActivity(session.user.id, 'Created new ' + getRoleLabel(role) + ' account: ' + (serverUser.username || name));
        alert('Account created successfully.');
        newAccountForm.reset();
        signupFormWrapper.style.display = 'none';
        renderAdminTable();
        renderRolesMatrix();
        updateActivityFeed();
      })
      .catch(function(err){
        alert(err.message || 'Unable to create account.');
      });
    });
  }

  var switchAdminBtn = document.getElementById('switch-admin-btn');
  if (switchAdminBtn) {
    switchAdminBtn.addEventListener('click', function(){
      if (confirm('Switch to another admin account?')) {
        auth.logout('Switch admin');
        window.location.replace('login.html');
      }
    });
  }

  renderAdminTable();
  renderRolesMatrix();
  bindAdminTableActions();
  bindRoleSelects();
  bindPermissionToggles();
  updateActivityFeed();
})();
